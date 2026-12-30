import { env } from '../config/env.js';
import { ApiError } from '../middleware/error.js';

type ZenithPayAssignmentResponse = {
  status?: boolean | string;
  response_code?: string;
  message?: string;
  error?: string;
  accountReference?: string;
  accountName?: string;
  bankName?: string;
  accountNumber?: string;
};

type ZenithPayPwtResponse = Record<string, unknown>;

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function nestedRecords(value: unknown): Record<string, unknown>[] {
  const root = record(value);
  if (!root) return [];
  const records = [root];
  for (const key of ['data', 'transaction_details', 'account_details', 'payment_details', 'transaction', 'result']) {
    const child = record(root[key]);
    if (child) records.push(child);
  }
  const data = record(root.data);
  if (data) for (const key of ['transaction_details', 'account_details', 'payment_details', 'transaction', 'result']) {
    const child = record(data[key]);
    if (child) records.push(child);
  }
  return records;
}

function pickText(value: unknown, keys: string[]): string | null {
  for (const source of nestedRecords(value)) for (const key of keys) {
    const item = source[key];
    if (typeof item === 'string' || typeof item === 'number') {
      const text = String(item).trim();
      if (text) return text;
    }
  }
  return null;
}

function pickAmount(value: unknown): number | null {
  const amount = pickText(value, ['payable_amount', 'amount_payable', 'payable', 'amount_paid', 'amountPaid', 'amount', 'total_amount', 'totalAmount']);
  if (!amount) return null;
  const parsed = Number(amount);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function subscriptionHeaders() {
  if (!env.ZENITHPAY_SUBSCRIPTION_API_KEY) {
    throw new ApiError(500, 'ZenithPay subscription payments are not configured on this server', 'ZENITHPAY_SUBSCRIPTION_NOT_CONFIGURED');
  }
  return { Accept: 'application/json', Authorization: `Bearer ${env.ZENITHPAY_SUBSCRIPTION_API_KEY}`, 'Content-Type': 'application/json' };
}

async function pwtRequest(path: string, body: Record<string, unknown>, idempotencyKey?: string) {
  const headers: Record<string, string> = subscriptionHeaders();
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
  const response = await fetch(`${env.ZENITHPAY_SUBSCRIPTION_BASE_URL.replace(/\/+$/, '')}${path}`, {
    method: 'POST', headers, body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(20_000)
  });
  const data = await response.json().catch(() => null) as ZenithPayPwtResponse | null;
  if (!response.ok || !data || data.status !== true) {
    const reason = data ? pickText(data, ['message', 'error', 'detail']) : null;
    // PWT is an account-level capability that ZenithPay must approve. Turn
    // this known provider response into a safe, actionable partner message;
    // there is no payment order to reconcile or pay when this is returned.
    if (reason && /admin\s+approval\s+is\s+required\s+for\s+this\s+service/i.test(reason)) {
      console.warn('[subscription-payment] ZenithPay PWT rejected initialization because merchant approval is required.');
      throw new ApiError(
        503,
        'Online subscription checkout is not enabled for this merchant account. Enter the business owner’s BVN to request a dedicated virtual account instead. The subscription activates only after the exact plan amount is confirmed.',
        'SUBSCRIPTION_PWT_APPROVAL_REQUIRED'
      );
    }
    throw new ApiError(502, reason ?? `ZenithPay payment request was not confirmed (HTTP ${response.status}).`, 'ZENITHPAY_SUBSCRIPTION_PROVIDER_ERROR');
  }
  return data;
}

async function assignDedicatedAccount(params: {
  bvn: string;
  accountName: string;
  firstName: string;
  lastName: string;
  email: string;
}, requestUrl: string, requestHeaders: Record<string, string>, logContext: string) {
  const body = new URLSearchParams({
    bvn: params.bvn,
    account_name: params.accountName,
    first_name: params.firstName,
    last_name: params.lastName,
    email: params.email
  });
  const response = await fetch(requestUrl, {
    method: 'POST',
    headers: { ...requestHeaders, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
    redirect: 'error',
    signal: AbortSignal.timeout(20_000)
  });
  const data = await response.json().catch(() => ({})) as ZenithPayAssignmentResponse;
  const successful = data.status === true || data.status === 'success' || data.response_code === '00';
  if (!response.ok || !successful || !data.accountNumber || !data.accountName) {
    const reason = data.message ?? data.error ?? 'ZenithPay could not assign a dedicated account';
    const safeReason = params.bvn ? reason.split(params.bvn).join('[redacted]') : reason;
    console.error(`${logContext} dedicated account assignment rejected`, {
      httpStatus: response.status,
      responseCode: data.response_code ?? null,
      message: safeReason
    });
    if (/admin\s+approval\s+is\s+required\s+for\s+this\s+service/i.test(safeReason)) {
      throw new ApiError(503, 'The subscription virtual account service is not approved for this merchant account yet. Contact K-TECH support to have the payment provider enable it.', 'SUBSCRIPTION_DVA_APPROVAL_REQUIRED');
    }
    throw new ApiError(502, safeReason, logContext === '[zenithpay-subscription]' ? 'ZENITHPAY_SUBSCRIPTION_DVA_FAILED' : 'ZENITHPAY_DEDICATED_ACCOUNT_FAILED');
  }
  return {
    accountNumber: String(data.accountNumber).trim(),
    accountName: String(data.accountName).trim(),
    bankName: data.bankName?.trim() || 'ZenithPay',
    accountReference: data.accountReference?.trim() || null
  };
}

function baseUrl() {
  return env.ZENITHPAY_BASE_URL.replace(/\/+$/, '');
}

function headers() {
  if (!env.ZENITHPAY_API_KEY) {
    throw new ApiError(500, 'ZenithPay is not configured on this server', 'ZENITHPAY_NOT_CONFIGURED');
  }
  return {
    Accept: 'application/json',
    Authorization: `Bearer ${env.ZENITHPAY_API_KEY}`,
    'Content-Type': 'application/x-www-form-urlencoded'
  };
}

/**
 * ZenithPay's documented dedicated-account endpoint. The gateway requires an
 * x-www-form-urlencoded body (not JSON) and calls the bearer token an API key
 * in its dashboard. This service is server-only: the token is never returned
 * to Flutter or the web client.
 */
export const zenithpayService = {
  async assignDedicatedAccount(params: {
    bvn: string;
    accountName: string;
    firstName: string;
    lastName: string;
    email: string;
  }) {
    return assignDedicatedAccount(params, `${baseUrl()}/api/dedicated_account/assign`, headers(), '[zenithpay]');
  },

  /** Subscription-only DVA fallback; the full BVN is sent upstream but never stored locally. */
  async assignSubscriptionDedicatedAccount(params: {
    bvn: string;
    accountName: string;
    firstName: string;
    lastName: string;
    email: string;
  }) {
    return assignDedicatedAccount(
      params,
      `${env.ZENITHPAY_SUBSCRIPTION_BASE_URL.replace(/\/+$/, '')}/api/dedicated_account/assign`,
      subscriptionHeaders(),
      '[zenithpay-subscription]'
    );
  },

  /** Initializes a payment-specific transfer order using the isolated subscription merchant profile. */
  async createSubscriptionPayment(params: { amountNaira: number; email: string; merchantReference: string; partnerId: string }) {
    const callbackUrl = env.ZENITHPAY_SUBSCRIPTION_CALLBACK_URL;
    if (!callbackUrl || !callbackUrl.startsWith('https://')) {
      throw new ApiError(500, 'Set a public HTTPS ZENITHPAY_SUBSCRIPTION_CALLBACK_URL before enabling ZenithPay subscriptions.', 'ZENITHPAY_SUBSCRIPTION_CALLBACK_URL_REQUIRED');
    }
    const response = await pwtRequest('/api/transaction/initialize', {
      amount: params.amountNaira,
      email: params.email,
      callback_url: callbackUrl,
      // Keep the transfer amount equal to the amount displayed to the partner.
      fee_bearer: 'merchant',
      meta_data: { customer_id: params.partnerId, order_id: params.merchantReference }
    }, `partner-subscription:${params.merchantReference}`);
    const orderNo = pickText(response, ['orderNo', 'order_no']);
    const checkoutUrl = pickText(response, ['checkout_link', 'checkout_url']);
    const data = record(response.data);
    const account = record(data?.account_details) ?? record(data?.payment_account) ?? {};
    if (!orderNo || !checkoutUrl) {
      throw new ApiError(502, 'ZenithPay did not return the payment order and checkout link.', 'ZENITHPAY_SUBSCRIPTION_INVALID_RESPONSE');
    }
    let checkout: URL;
    try { checkout = new URL(checkoutUrl); } catch { throw new ApiError(502, 'ZenithPay returned an invalid checkout link.', 'ZENITHPAY_SUBSCRIPTION_INVALID_RESPONSE'); }
    const configuredHost = new URL(env.ZENITHPAY_SUBSCRIPTION_BASE_URL).host;
    if (checkout.protocol !== 'https:' || checkout.host !== configuredHost) {
      throw new ApiError(502, 'ZenithPay returned a checkout link on an unexpected host.', 'ZENITHPAY_SUBSCRIPTION_INVALID_RESPONSE');
    }
    return {
      orderNo,
      checkoutUrl: checkout.toString(),
      statusUrl: pickText(response, ['status_url']),
      accountNumber: pickText(account, ['account_number', 'accountNumber']),
      accountName: pickText(account, ['account_name', 'accountName']),
      bankName: pickText(account, ['bank_name', 'bankName']),
      amount: pickAmount(response),
      currency: pickText(response, ['currency']) ?? 'NGN'
    };
  },

  /** Queries an owned PWT order; this is a provider status check, not a local-only lookup. */
  async getSubscriptionPaymentStatus(orderNo: string) {
    const response = await pwtRequest('/api/transaction/status', { order_no: orderNo });
    const returnedOrderNo = pickText(response, ['order_no', 'orderNo']);
    if (returnedOrderNo && returnedOrderNo !== orderNo) {
      throw new ApiError(502, 'ZenithPay returned status for a different payment order.', 'ZENITHPAY_SUBSCRIPTION_ORDER_MISMATCH');
    }
    return {
      status: (pickText(response, ['status', 'payment_status', 'paymentStatus']) ?? 'pending').toLowerCase(),
      amount: pickAmount(response),
      currency: pickText(response, ['currency']) ?? 'NGN',
      orderNo: returnedOrderNo ?? orderNo
    };
  }
};
