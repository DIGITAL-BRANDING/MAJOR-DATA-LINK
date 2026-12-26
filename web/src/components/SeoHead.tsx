import { useEffect } from 'react';

const SITE_ORIGIN = 'https://k-tech.com.ng';
const DEFAULT_IMAGE = `${SITE_ORIGIN}/branding/logo.png`;

type SeoHeadProps = {
  title: string;
  description: string;
  path: string;
  keywords: string[];
  schema?: Record<string, unknown>;
  noindex?: boolean;
};

function setMeta(attribute: 'name' | 'property', key: string, content: string) {
  let element = document.head.querySelector<HTMLMetaElement>(`meta[${attribute}="${key}"]`);
  if (!element) {
    element = document.createElement('meta');
    element.setAttribute(attribute, key);
    document.head.appendChild(element);
  }
  element.content = content;
}

export default function SeoHead({ title, description, path, keywords, schema, noindex = false }: SeoHeadProps) {
  const canonical = new URL(path, SITE_ORIGIN).toString();
  const schemaJson = schema ? JSON.stringify(schema) : '';

  useEffect(() => {
    document.title = title;
    setMeta('name', 'description', description);
    setMeta('name', 'keywords', keywords.join(', '));
    setMeta('name', 'robots', noindex ? 'noindex, nofollow' : 'index, follow, max-image-preview:large');
    setMeta('property', 'og:type', 'website');
    setMeta('property', 'og:site_name', 'K-TECH SOLUTIONS');
    setMeta('property', 'og:title', title);
    setMeta('property', 'og:description', description);
    setMeta('property', 'og:url', canonical);
    setMeta('property', 'og:image', DEFAULT_IMAGE);
    setMeta('name', 'twitter:card', 'summary');
    setMeta('name', 'twitter:title', title);
    setMeta('name', 'twitter:description', description);
    setMeta('name', 'twitter:image', DEFAULT_IMAGE);

    let canonicalLink = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    if (!canonicalLink) {
      canonicalLink = document.createElement('link');
      canonicalLink.rel = 'canonical';
      document.head.appendChild(canonicalLink);
    }
    canonicalLink.href = canonical;

    let structuredData = document.getElementById('page-structured-data') as HTMLScriptElement | null;
    if (schemaJson) {
      if (!structuredData) {
        structuredData = document.createElement('script');
        structuredData.id = 'page-structured-data';
        structuredData.type = 'application/ld+json';
        document.head.appendChild(structuredData);
      }
      structuredData.textContent = schemaJson;
    } else {
      structuredData?.remove();
    }
  }, [canonical, description, keywords, noindex, schemaJson, title]);

  return null;
}
