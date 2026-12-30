# Major Data Link Partner API

**Version:** 1.0 (commercial partner specification)  
**Currency:** NGN (Naira)  
**Format:** JSON over HTTPS

## Manufa

Wannan API ɗin na bai wa approved partners damar sayar da Data, Airtime,
Cable TV, da Electricity ta manhajarsu/website dinsu. Partner zai caje
abokin cinikinsa yadda ya ga dama, sannan a cire masa kuɗin wholesale daga
partner wallet dinsa a Major Data Link.

> **Muhimmi:** Kada a bai wa partner login na admin, API token na upstream
> provider, ko JWT/PIN na customer. Partner API sai an kare shi da **API key
> na partner**, IP allow-list (idan zai yiwu), da partner wallet daban.

## Production access

Za a ba partner `base_url` da `X-API-Key` bayan an amince da shi kuma an biya
kuɗin fara amfani/ya saka kuɗi a partner wallet. `webhook_secret` sai partner
ya saita webhook URL dinsa; secret ɗin yana bayyana sau ɗaya ne kawai.

| Abu | Ma'ana |
| --- | --- |
| `base_url` | Production URL, misali `https://api.yourdomain.com/api/v1` |
| `X-API-Key` | Sirrin key na wannan partner kawai |

Ana amfani da **HTTPS kawai**. Kar a sa API key a Flutter/web frontend ko a
public GitHub repository; a ajiye shi a server/environment variable na partner.

## Deployment da ƙirƙirar partner

Bayan deploy, a fara aiwatar da Prisma migration sannan a ƙirƙiri partner daga
backend directory:

```bash
npm run prisma:migrate:deploy
npm run partner:create -- "Sunan Kasuwanci" partner@example.com 50000 08012345678
```

Command ɗin zai nuna API key **sau ɗaya kawai**. A ba partner key ɗin ta hanya
mai tsaro, kuma a saka opening balance a Naira a argument na uku (misali `50000`).
Phone number na huɗu yana da muhimmanci idan partner zai sami permanent funding
account.
Idan key ya zube, a revoke shi a database/admin tooling sannan a ƙirƙiri sabo;
ba a ajiye plaintext key a database.

## Farashi da biyan kuɗi

Farashin data plans yana canzawa. Partner ya riƙa kiran `GET /data/plans` kafin
ya nuna farashi ko ya sayar da plan. `amount` da API ta dawo da shi shi ne
wholesale/partner debit price a Naira; partner zai iya ƙara ribarsa kafin ya
nuna retail price.

### Tsarin farashi da za a iya amfani da shi

Waɗannan **samfuran tiers ne**, ba lallai su zama final price ba. Owner ya
cika su kafin ya wallafa documentation ga partners.

| Tier | Kuɗin farawa | Minimum wallet float | Amfani |
| --- | ---: | ---: | --- |
| Starter | ₦[Cika] | ₦[Cika] | Ƙaramin reseller/app |
| Business | ₦[Cika] | ₦[Cika] | Yawan transactions, webhook |
| Enterprise | A tattauna | A tattauna | Custom limits, support, IP allow-list |

Za a iya cajin partner ta hanyoyi uku: one-time onboarding fee, monthly API
access fee, ko margin da ke cikin wholesale price. A bayyana wanda aka zaɓa a
contract/invoice; kar a ɓoye fee bayan transaction.

## Authentication

Kowane request na partner API yana buƙatar headers masu zuwa:

```http
X-API-Key: mdl_live_your_secret_key
Content-Type: application/json
Accept: application/json
Idempotency-Key: unique-request-id
```

- `X-API-Key` wajibi ne ga duk endpoint sai health check.
- `Idempotency-Key` wajibi ne ga duk purchase request. Idan partner ya sake
  tura request iri ɗaya saboda timeout, ba za a cire wallet sau biyu ba.
- A samar da key ɗaya ga production, wani daban ga sandbox. Idan key ya zube,
  a revoke/rotate shi nan da nan.

## Response format

Success:

```json
{
  "status": true,
  "message": "Transaction processed",
  "data": {
    "reference": "MDL-20260904-ABC123",
    "balance_after": 12500
  }
}
```

Failure:

```json
{
  "status": false,
  "message": "Insufficient partner wallet balance",
  "code": "INSUFFICIENT_BALANCE"
}
```

## HTTP status codes

| Code | Ma'ana | Abin da partner zai yi |
| --- | --- | --- |
| 200 / 201 | An karɓa/an gama | Duba `status` a response |
| 400 | Request ba daidai ba | Gyara request |
| 401 | API key babu ko ba daidai ba | Duba/rotate key |
| 403 | Partner ba shi da damar service | Tuntuɓi support |
| 409 | An sake amfani da reference/key ba daidai ba | Yi amfani da sabon unique key |
| 422 | Fields ba su cika ka'ida ba | Duba validation details |
| 429 | An wuce rate limit | Jira sannan a retry da exponential backoff |
| 500 / 502 / 503 | Matsalar sabar/provider | Kada a ƙirƙiri sabon purchase; bincika status da reference |

## Endpoints

### Ayyukan da suke live a v1

Wannan release ta kunna **wallet balance, data plans/data purchase, airtime
purchase, WAEC/NECO/NABTEB/NBAIS result tokens, NIN/BVN slip verification, da transaction lookup**. Cable TV, electricity, da webhooks suna
cikin wannan commercial specification amma ba a kunna su a `/api/v1` ba tukuna;
kar a tallata su ga partner sai an fitar da su.

### 1. Health check

`GET /health`

Ana amfani da shi don sanin ko service tana aiki.

```json
{ "status": true, "service": "major-data-link-partner-api" }
```

### 2. Partner wallet balance

`GET /wallet/balance`

```json
{
  "status": true,
  "data": { "balance": 25000, "currency": "NGN" }
}
```

### 2a. Partner wallet funding

`GET /wallet/balance` kuma yana iya dawo da permanent partner funding account:

```json
{
  "status": true,
  "data": {
    "balance": 25000,
    "currency": "NGN",
    "virtual_account_number": "0123456789",
    "virtual_account_bank": "PalmPay"
  }
}
```

Idan `virtual_account_number` babu, partner zai iya kiran:

`POST /wallet/funding-account`

Wannan yana ƙirƙirar permanent virtual account idan payment gateway ta yarda
da partner profile. Ana buƙatar phone number a partner profile.

Idan permanent account bai samu ba saboda KYC/gateway policy, yi amfani da
Exact Transfer:

`POST /wallet/fund/dynamic`

```json
{ "amount": 50000 }
```

Response zai ba da temporary account number, reference, da expiry. Partner zai
biya exact amount, sannan zai iya duba transaction da `POST /wallet/fund/verify`
da `{ "reference": "..." }`.

### 3. Data networks/plans

`GET /data/plans/{network}`

`network` misali: `MTN`, `GLO`, `AIRTEL`, ko `9MOBILE` (a yi amfani da exact
value da service ta bayar).

Optional query: `?category=SME`

```json
{
  "status": true,
  "data": [
    {
      "id": "plan-id-from-api",
      "name": "1GB SME",
      "amount": 350,
      "validity": "30 days"
    }
  ]
}
```

### 4. Buy data

`POST /data/purchase`

```json
{
  "network": "MTN",
  "plan_id": "plan-id-from-api",
  "phone": "08012345678"
}
```

```bash
curl -X POST "$BASE_URL/data/purchase" \
  -H "X-API-Key: $MDL_API_KEY" \
  -H "Idempotency-Key: 7c22f0d2-unique-per-order" \
  -H "Content-Type: application/json" \
  -d '{"network":"MTN","plan_id":"plan-id-from-api","phone":"08012345678"}'
```

### 5. Buy airtime

`POST /airtime/purchase`

```json
{
  "network": "AIRTEL",
  "phone": "08012345678",
  "amount": 100
}
```

### 5a. Exam result-checker tokens

Waɗannan endpoints suna ba Full API partners damar duba farashi/stock sannan su
sayi prepaid result-checker token daga partner wallet. Ana karɓar quantity daga
1 zuwa 10. A kira price endpoint kafin a nuna farashi, saboda admin na iya
canza farashin retail da partner daban-daban.

**Prices and stock:** `GET /result-pins/prices`

Response yana nuna farashin partner account, adadin stock da ya rage, da ko an
kunna service. Ba ya mayar da PIN ko serial.

```json
{
  "status": true,
  "data": [
    { "exam_type": "WAEC", "service": "WAEC_PIN", "label": "WAEC Result Checker PIN", "unit_price": 5150, "in_stock": 24, "is_active": true },
    { "exam_type": "NECO", "service": "NECO_PIN", "label": "NECO Result Checker Token", "unit_price": 2150, "in_stock": 9, "is_active": true },
    { "exam_type": "NABTEB", "service": "NABTEB_PIN", "label": "NABTEB Result Checker PIN", "unit_price": 900, "in_stock": 3, "is_active": true },
    { "exam_type": "NBAIS", "service": "NBAIS_PIN", "label": "NBAIS Result Checker Token", "unit_price": 900, "in_stock": 5, "is_active": true }
  ]
}
```

**Purchase:** send one of these requests:

| Exam | Endpoint |
| --- | --- |
| WAEC | `POST /result-pins/WAEC/purchase` |
| NECO | `POST /result-pins/NECO/purchase` |
| NABTEB | `POST /result-pins/NABTEB/purchase` |
| NBAIS | `POST /result-pins/NBAIS/purchase` |

Request body:

```json
{ "quantity": 2 }
```

Kowane purchase yana buƙatar `Idempotency-Key` na musamman mai tsawon haruffa
8 zuwa 128. A sake amfani da key ɗin nan kaɗai idan ana retry na wannan order.
PIN da serial ana dawo da su bayan successful stock allocation:

```json
{
  "status": true,
  "message": "Purchase successful",
  "data": {
    "reference": "MDL-1797790000000-AB12CD34",
    "exam_type": "NBAIS",
    "quantity": 2,
    "unit_price": 900,
    "amount": 1800,
    "pins": ["1234-5678-9012", "2345-6789-0123"],
    "serials": ["NBAIS-001", "NBAIS-002"],
    "balance_after": 43450
  }
}
```

Idan stock bai isa ba, API zai dawo da `409 RESULT_PIN_OUT_OF_STOCK` kuma ya
mayar da wallet debit. Idan babu serial ga kati, serial ɗin zai zama blank string.
Ku kiyaye PIN/serial kuma ku nuna su ga customer da ya saya kawai.

### 5b. NIN/BVN verification

**Farashi:** `GET /verification/prices` — a kira wannan kafin request saboda
farashi da availability na iya canzawa. Wannan endpoint yana nuna farashin da
ka (partner) za a caje ka, wanda admin zai iya saita daban da farashin da
retail web/app users ke biya (duba "Verification Pricing" a AdminJS ko
`PATCH /api/admin/service-prices/:service`'s `partner_selling_price` field).
Idan admin bai saita partner price ba, za a yi amfani da retail price a
maimako.

**Enterprise pricing per partner:** Ana iya saita farashin daban-daban ga kowane
partner account daga Admin → Partner Pricing → Enterprise rate for one partner.
Farashin da aka saita yana aiki ne ga duk API keys na wannan account, kuma ba ya
canza shared partner price ko na sauran partners. A bar service babu komai domin
ya ci gaba da amfani da shared partner rate. Partner na iya duba fixed-service
catalog ɗinsa ta `GET /pricing`; `GET /verification/prices` ya ci gaba da nuna
farashin NIN/BVN kawai. API key ɗin da aka danganta da account shi ne ke tantance
farashin da za a caje. Kalmar sirrin portal ta shiga dashboard ce kawai.

**Subscription plans:** Subscription type ana ƙirƙirawa da kuma ware shi daga
Admin → Partner Subscriptions / Partner Lookup. Partner ba ya iya zaɓar ko sauya
Tier daga portal ko API. Partner zai iya duba plan ɗin da admin ya ware masa, ya
samar da exact subscription payment ta provider ɗin da aka saita (KatPay ko ZenithPay), sannan ya duba payment status ta waɗannan API-key
endpoints. Ana kunna sabon plan ne bayan an tabbatar da biyan ainihin adadin. Har
sai an tabbatar, tsohon wallet-funding arrangement na partner ɗin yana nan. Plan
ɗin da ya kunna yana iya saita fixed price ga NIN
slips, BVN slips, IPE, validation, personalization, da modification groups;
Airtime da Data suna amfani da percent discount. API ɗin yana cire service groups
da admin ya kashe daga `GET /pricing`/`GET /verification/prices`, kuma yana
ƙin kiran su da `PARTNER_SERVICE_DISABLED`. Biyan subscription yana waje da
partner wallet kuma ba ya canza wallet balance.
Idan wallet bai iya biyan farashin service ba, subscription access yana tsayawa kuma
`assigned` zai nuna plan ɗin da admin ya ware domin partner ya biya kuɗin plan ɗin
daidai ya sake kunna shi. Biyan plan ba ya ƙara kuɗi cikin wallet; wallet funding
na service requests dabam yake.

**Duba assigned/current subscription:** `GET /subscriptions`

```http
GET https://k-tech.com.ng/api/v1/subscriptions
X-API-Key: mdl_live_your_partner_api_key
```

Yana mayar da `current`, `assigned` (plan da admin ya ware amma ba a biya ba), da
`checkout` idan akwai payment da ake jira. `service_rules` suna nuna services da
admin ya kunna, fixed price a kowane request, ko discount na Airtime/Data.

**Samar da exact subscription payment:** `POST /subscriptions/checkout`

```http
POST https://k-tech.com.ng/api/v1/subscriptions/checkout
X-API-Key: mdl_live_your_partner_api_key
Content-Type: application/json

{}
```

Babu `plan_id` a body; endpoint ɗin yana amfani da plan da admin ya ware wa
partner. Idan payment yana jiran biya, endpoint zai dawo da payment ɗin da yake
akwai maimakon ƙirƙirar wani daban.

Idan ZenithPay PWT ya dawo da `SUBSCRIPTION_PWT_APPROVAL_REQUIRED`, partner zai
iya sake kiran wannan endpoint da BVN na mai kasuwancin domin a nemi dedicated
virtual account ta credentials na subscription:

```json
{ "bvn": "12345678901" }
```

Ana tura BVN zuwa ZenithPay don neman account, amma ba a ajiye cikakken BVN a
subscription records. Account ɗin yana cikin subscription
payment intent. Ba a kunna plan sai signed ZenithPay webhook ya tabbatar da transfer
da ya yi daidai da subscription fee. Idan amount ɗin bai yi daidai ba, plan ba zai
kunna ba kuma transfer ɗin zai shiga wallet na partner.

```json
{
  "status": true,
  "message": "Exact subscription payment is ready.",
  "data": {
    "reference": "NIMC-SUB-1798635012200-NAJC7WQM",
    "plan_name": "NIMC AGREGATOR TIER 2 = NOVICE",
    "payment_method": "katpay_transfer",
    "amount": 25000,
    "account_number": "0123456789",
    "account_name": "PAYMENT ACCOUNT NAME",
    "bank_name": "PROVIDER BANK",
    "expires_at": null,
    "checkout_url": "https://provider.example/checkout/example",
    "status": "pending",
    "message": null
  }
}
```

**Duba biyan subscription:** `GET /subscriptions/checkout/{reference}`

```http
GET https://k-tech.com.ng/api/v1/subscriptions/checkout/NIMC-SUB-1798635012200-NAJC7WQM
X-API-Key: mdl_live_your_partner_api_key
```

Response ɗin `data.status` zai zama `pending`, `success`, `failed`, ko `review`.
Reference ɗin na partner account ɗin da ya ƙirƙira payment ne kawai zai yi aiki.
Dedicated-account payments suna jiran signed webhook; `pending` yana nufin ba a
tabbatar da transfer ba tukuna.
Haka nan, ana iya duba wallet balance ta `GET /wallet/balance`. A kira waɗannan
endpoints daga backend ɗin partner; kada a saka `X-API-Key` cikin browser code.

**Private enterprise offer code:** Bayan partner ya yi rajista, dashboard zai
nuna masa code kamar `KTECH-ENT-AB12CD34EF`. Wannan code na gane offer ɗin da aka
keɓe wa account ɗin, don haka partner ya san cewa farashin nasa ne kawai. Code ɗin
ba password ba ne kuma ba ya ba da damar neman rangwame; billing na duba partner
account/API key sannan ya ɗauki farashin da admin ya ajiye. Kada a saka code ɗin a
frontend ko a tura shi a matsayin API key.

**Enterprise registration:** `POST /api/partner-portal/register` na karɓar
`business_name`, `contact_name`, `contact_phone`, `company_registration_number`,
`business_type`, `website_url`, `use_case`, `expected_monthly_volume`,
`requested_services` (array), `integration_environment` (`sandbox`, `production`,
ko `both`), `technical_contact_email`, `technical_contact_phone`, `email`, da
`password`. Bayan submit, partner yana iya shiga portal amma account ɗin yana
`pending_review` har sai admin ya approve shi. Offer code ɗin yana bayyana a
profile bayan an ƙirƙiri account, kuma ana iya ganin/ba da shi daga Admin → Partner
Pricing.

**NIN Slip by NIN:** `POST /verification/nin/by-nin`

```json
{ "nin": "12345678901", "tier": "premium" }
```

**NIN Slip by phone:** `POST /verification/nin/by-phone`

```json
{ "phone": "08012345678", "tier": "standard", "version": "v1" }
```

`version` is optional. `v1` uses the default managed route and may retry through
an alternate route after a confirmed failure; `v2`, `v3`, and `v4` select separate
managed routing profiles. Each version uses its own partner price. If omitted,
the configured default route is used. Upstream routing is managed by K-Tech and
may change; integrations should rely on this API contract rather than a specific
upstream provider. An uncertain outcome is kept pending for reconciliation and
is not sent to the manual-request queue as a new manual order. Use the returned
reference with `GET /verification/slip/{reference}` to check status.

**NIN Personal Information Slip:** `POST /verification/nin/personal-info`

Yana mayar da rahoton Personal Information (bayanan identity tare da hoto) a
matsayin PDF. Ka aiko **ɗaya kacal** daga cikin `nin` ko `phone` (11 digits
kowanne); aika duka biyu ko babu ko ɗaya zai dawo da `422`.

```json
{ "nin": "12345678901" }
```

```json
{ "phone": "08012345678" }
```

Response yana da tsari ɗaya da sauran slips (`data.user_data`, `data.pdf_base64`,
`data.reference`, `data.balance_after`). Ana caji ne a ƙarƙashin
`NIN_PERSONAL_INFO_SLIP` (by NIN) ko `NIN_PHONE_PERSONAL_INFO_SLIP` (by phone),
kuma ana mayar da kuɗi idan lookup ɗin ya gaza. Farashin yana cikin
`GET /verification/prices`.

**NIN Slip by demographic:** `POST /verification/nin/by-demographic`

```json
{ "firstname": "Amina", "lastname": "Usman", "dob": "1996-05-18", "gender": "FEMALE" }
```

**BVN Slip:** `POST /verification/bvn/slip`

```json
{ "bvn": "12345678901", "tier": "premium" }
```

**Fast submit-and-poll (optional, backward compatible):** Append `?async=1` to
any of the NIN/BVN slip submit endpoints above. The API immediately returns
`202 Accepted` with `data.reference` and `data.status: "pending"`; poll
`GET /verification/slip/{reference}` using the same partner API key until
`state` is `success`, `failed`, or `review`. A successful poll returns the
usual `user_data`/`pdf_base64` fields. The reference is scoped to the partner
that submitted it. Without `?async=1`, the existing synchronous response
contract remains unchanged. Keep the same `Idempotency-Key` for a retry of the
same submit, and never submit a second order while the result is pending.

Partner V1 slips use the default managed route with alternate-route fallback
after a confirmed failure. V2 selects a separate managed route. The underlying
provider selection is intentionally managed by K-Tech and is not part of the
partner API contract.

Kowane verification request yana buƙatar `Idempotency-Key`. Response na iya
ƙunsar `user_data`, `pdf_base64`, ko `pdf_url`; waɗannan bayanai ne masu
matuƙar sirri. Partner ya adana su ne kawai idan yana da doka/consent, kada ya
rubuta su a application logs, kuma ya mayar da response da `Cache-Control: no-store`.
K-Tech yana riƙe verification slip (`pdf_base64`/`pdf_url`) na awanni 48 kacal
daga lokacin da aka kammala request. Bayan lokacin ya wuce, status, reference,
balance da transaction history suna nan, amma slip ɗin ba zai sake fitowa a
status poll ko idempotent replay ba.

### 5c. Async NIN services

Waɗannan services suna mayar da `202 Accepted` tare da `ticket_id`. Partner ya
riƙa poll status endpoint da ticket ɗin; kada ya sake submit da sabon
`Idempotency-Key` yayin da `status` yake `pending`.

| Service | Submit | Status |
| --- | --- | --- |
| NIN Validation | `POST /verification/nin/validation` | `GET /verification/nin/validation/{ticket_id}` |
| NIN IPE Clearance | `POST /verification/nin/ipe-clearance` | `GET /verification/nin/ipe-clearance/{ticket_id}` |
| NIN Personalization | `POST /verification/nin/personalization` | `GET /verification/nin/personalization/{ticket_id}` |

For IPE, an optional `client_reference` (your own unique order ID, max 100
characters) may be included in the submit body. We echo it unchanged as
`data.client_reference` in completion webhooks so your receiver can find its
own pending order. Always save our returned `data.reference` and `data.ticket_id`
as fallback correlation keys. The webhook `reference` is the MDL transaction
reference; `ticket_id` is the upstream provider ticket. They are different IDs.

Example IPE request body:

```json
{ "tracking_id": "01234567890", "ipe_type": "inprocessing_error", "client_reference": "maria-order-1042" }
```

NIN Validation, IPE Clearance, and NIN Personalization normally complete within **6–72 hours**. Personalization can be instant when our network is stable. If an administrator has routed a service to Manual admin processing, the submit response still returns a `pending` ticket; poll its status endpoint until the administrator completes it or reverses it.

NIN Validation body:

```json
{ "nin": "12345678901", "validation_type": "nin_validation" }
```

`validation_type` zai iya zama: `nin_validation`, `no_record`, `sim`,
`bank_validation`, `update_records`, `modification`, `photo_error`, ko
`v.nin_validation`.

IPE Clearance ko Personalization body:

```json
{ "tracking_id": "your-tracking-id" }
```

### 5d. TIN generation (manual processing)

TIN generation requests are charged from the partner wallet and queued for
admin processing. The request remains `pending` until an administrator
completes it or declines it. Configure a partner-specific price in Admin →
Partner Pricing; otherwise the service uses the existing retail price. The
result is delivered through the configured completion webhook and can also be
retrieved from `GET /identity/requests/{reference}`.

| Operation | Endpoint |
| --- | --- |
| Partner prices | `GET /identity/tin-generation/prices` |
| Submit TIN request | `POST /identity/tin-generation` |

Include an `Idempotency-Key` header (8–128 characters) on every submission and
reuse the same key on retries. The endpoint requires a `FULL_API` partner tier.
For a company request, include:

```json
{
  "tin_type": "company",
  "business_type": "Limited Liability Company",
  "business_reg_no": "RC123456",
  "cac_status_report": {
    "name": "cac-status-report.pdf",
    "mime_type": "application/pdf",
    "base64": "BASE64_FILE_CONTENT"
  }
}
```

`cac_status_report` is optional. Accepted file types are PDF, JPEG, and PNG;
maximum decoded size is 4 MB. For an individual request:

```json
{
  "tin_type": "individual",
  "nin": "12345678901",
  "first_name": "Amina",
  "middle_name": "Bello",
  "last_name": "Usman",
  "date_of_birth": "1996-05-18"
}
```

The HTTP 201 response contains the MDL `reference`, `balanceAfter`, and
`status: "pending"`. Applicant details and uploaded files are stored encrypted
and are shown only to authorized admins. There is currently no TIN-specific
automated provider adapter: admins review and process these orders from the
Manual Provider Dispatch/Partner Request Queue workflow, then attach the result
when completing the request. Partners receive the result via status lookup and
completion webhook.

### 6. Cable TV *(planned)*

**Plans:** `GET /cable/plans/{provider}`

**Validate smartcard:** `POST /cable/validate`

```json
{ "provider": "DSTV", "smartcard_number": "1234567890" }
```

**Subscribe:** `POST /cable/subscribe`

```json
{
  "provider": "DSTV",
  "smartcard_number": "1234567890",
  "plan_id": "plan-id-from-api"
}
```

### 7. Electricity *(planned)*

**Discos:** `GET /electricity/providers`

**Validate meter:** `POST /electricity/validate`

```json
{
  "disco": "IKEDC",
  "meter_number": "12345678901",
  "meter_type": "prepaid"
}
```

**Buy electricity:** `POST /electricity/purchase`

```json
{
  "disco": "IKEDC",
  "meter_number": "12345678901",
  "meter_type": "prepaid",
  "amount": 1000
}
```

Response na successful prepaid purchase zai iya ƙunsar `token` da `units`:

```json
{
  "status": true,
  "message": "Electricity token sent",
  "data": {
    "reference": "MDL-20260904-ABC123",
    "balance_after": 24000,
    "token": "1234-5678-9012-3456-7890",
    "units": "12.5"
  }
}
```

### 8. Transaction status

`GET /transactions/{reference}`

```json
{
  "status": true,
  "data": {
    "reference": "MDL-20260904-ABC123",
    "type": "data_purchase",
    "status": "success",
    "amount": 350,
    "created_at": "2026-09-04T10:30:00.000Z"
  }
}
```

`status` zai zama `pending`, `success`, `failed`, ko `reversed`. Idan purchase
ya dawo `pending`, partner ya duba wannan endpoint; backend kuma yana reconcile
pending NIN Validation/IPE/Personalization tickets a background kuma zai aika
webhook da zarar upstream ta ba terminal result. Kada ya sake sayar da order
ɗin da sabon idempotency key.

### 8.1 Request progress updates (fallback ga webhook)

`GET /transactions/{reference}/updates`

Wannan authenticated endpoint yana dawo da duk saƙonnin progress da admin ya
aika kan request ɗin. Partner ya kira shi bayan webhook ya gaza, ko lokacin da
request ke `pending`; kada ya sake submit/biya saboda neman update.

```json
{
  "status": true,
  "data": {
    "reference": "MDL-20260904-ABC123",
    "status": "pending",
    "updates": [{
      "id": "018f...",
      "message": "Your request is being processed; expect an update within 48 hours.",
      "created_at": "2026-09-26T12:00:00.000Z"
    }]
  }
}
```

## Webhooks

Webhooks suna aiki ne bayan partner ya saita public HTTPS callback URL. Major
Data Link yana ajiye event a durable delivery queue kafin ya aika shi; don haka
restart ko temporary network failure ba zai ɓatar da event ba.

### Saita webhook

`POST /webhook`

```json
{ "webhook_url": "https://partner.example.com/webhooks/major-data-link" }
```

Response zai ƙunshi `webhook_secret` sau ɗaya kawai. A ajiye shi a server
environment variable. Sake kiran endpoint ɗin yana rotate secret; queued old
deliveries za su ci gaba da amfani da old secret snapshot har su gama retry.

`GET /webhook` yana nuna URL da ko webhook an saita (`configured`), amma ba ya
taɓa mayar da secret.

Don gwaji: `POST /webhook/test`. Don delivery history: `GET /webhook/deliveries`.

URL dole ne HTTPS kuma ya nuna public internet host; localhost, private IP,
credentials a URL, da URL fragment ba a amince da su ba.

### Event da signature

Ana aika `transaction.updated` ga kowane terminal partner ledger transaction
(`success` ko `reversed`), ciki har da purchase da wallet funding. Ba a aika
NIN/BVN/PDF ko sauran PII a webhook payload ba; a samu irin bayanan ta secure
API request ɗin partner idan doka/consent ta bada dama.

Headers:

```http
X-MDL-Event: transaction.updated
X-MDL-Event-ID: 018f...
X-MDL-Timestamp: 1767600000
X-MDL-Signature: sha256=<HMAC-SHA256("<timestamp>.<raw request body>")>
```

Payload:

```json
{
  "id": "018f...",
  "event": "transaction.updated",
  "created_at": "2026-09-05T10:30:00.000Z",
  "data": {
    "reference": "MDL-20260904-ABC123",
    "status": "success",
    "type": "data_purchase",
    "amount": 350,
      "balance_after": 12150
  }
}
```

Partner ya tabbatar da HMAC-SHA256 da `webhook_secret` a kan **raw bytes** na
body tare da timestamp (`timestamp + '.' + rawBody`). Ya ƙi stale timestamp
(misali fiye da minti 5), ya deduplicate da `X-MDL-Event-ID`/payload `id`, kuma
ya mayar da HTTP 2xx cikin seconds 10. Duk non-2xx ko timeout ana retry sau 8:
1, 2, 4, 8, 16, 32, sannan 60 minutes. Delivery semantics **at-least-once** ne,
don haka partner ya zama idempotent. Status API shi ne source of truth idan
delivery ta gaza.

Idan admin ya aika progress message, ana aika `request.updated` mai `reference`,
`status`, `update_id`, da `message` da signature iri ɗaya. Idan wannan webhook
ya gaza, partner ya karanta sakon daga `GET /transactions/{reference}/updates`.

Ga async identity requests kamar IPE da NIN Validation, `transaction.updated`
na terminal success yana kuma ɗauke da `data.completion.result_endpoint`. Misali,
IPE yana nuna `/verification/nin/ipe-clearance/{ticket_id}`. Partner ya yi GET
da API key ɗinsa domin karɓar sakamakon provider; webhook ɗin status notice ne,
ba ya aika NIN ko cikakken sakamakon sirri a cikin body.

## Rate limits da operational rules

- Suggested limit: 60 requests/minute/partner; purchase endpoint 30/minute.
- Webhook retry ana sarrafa shi da backend: 1, 2, 4, 8, 16, 32, 60 minutes;
  max attempts 8. Partner zai maida 2xx bayan ya queue event a nasa side.
- A yi amfani da amount da plan ID daga latest plans response; kar a hard-code
  plan price.
- Phone/meter/smartcard da partner ya aiko na iya zama personal data. A yi
  amfani da HTTPS, a rage log, kuma a bi NDPA/ka'idojin sirri.
- Refund ba automatic bane ga duk `pending`; a tabbatar da status da reference
  kafin a yi reverse ko a sake kaya.

## Abubuwan da ke bukatar ƙarin planning kafin a faɗaɗa API

Backend ɗin na yanzu yana da `/api` endpoints na **customer app**, masu amfani
da `Authorization: Bearer <user JWT>` da transaction PIN. Ba daidai ba ne a
sayar da waɗancan endpoints kai tsaye ga resellers. A aiwatar da waɗannan kafin
production partner launch:

An riga an gina partner/auth, partner wallet/ledger, rate limits, status lookup,
partner portal, da signed outbound webhook queue. Abubuwan da suka rage kafin
faɗaɗa commercial program sun haɗa da sandbox environment daban, optional IP
allow-list, da review na legal/compliance/agreement kafin fara caji ko sarrafa bayanan
masu amfani.

## Support

Don samun API access, partner ya aiko da business name, technical contact,
production webhook URL (idan ana so), expected monthly volume, da IP addresses
(idan ana amfani da allow-list) zuwa: **[cika support email/WhatsApp]**.
