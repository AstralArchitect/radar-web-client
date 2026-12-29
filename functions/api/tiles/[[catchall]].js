/**
 * Cloudflare Pages Function - Proxy de tuiles cartographiques CartoDB
 * Route: /api/tiles/*
 */

const TILE_PATH_RE = /^(dark_all|light_all|rastertiles\/voyager)\/(\d{1,2})\/(\d{1,7})\/(\d{1,7})(@2x)?\.png$/;
const ALLOWED_EXACT_ORIGINS = new Set([
  'https://radar.19374629.xyz',
  'https://radar-web-client.pages.dev',
]);
const ALLOWED_PREVIEW_ORIGIN_RE = /^https:\/\/[a-z0-9-]+\.radar-web-client\.pages\.dev$/;

function isAllowedOrigin(origin) {
  if (!origin) return false;
  return ALLOWED_EXACT_ORIGINS.has(origin) || ALLOWED_PREVIEW_ORIGIN_RE.test(origin);
}

function getOriginFromUrl(rawUrl) {
  try {
    return new URL(rawUrl).origin;
  } catch {
    return null;
  }
}

export async function onRequest(context) {
  const { request, env, params } = context;
  const method = request.method.toUpperCase();

  if (method !== 'GET' && method !== 'HEAD') {
    return new Response('Method Not Allowed', {
      status: 405,
      headers: { Allow: 'GET, HEAD' },
    });
  }

  // Protection anti-hotlink : refuse les requêtes sans provenance autorisée
  const secFetchSite = request.headers.get('Sec-Fetch-Site');
  const originHeader = request.headers.get('Origin');
  const refererHeader = request.headers.get('Referer');
  const refererOrigin = refererHeader ? getOriginFromUrl(refererHeader) : null;

  if (secFetchSite && secFetchSite !== 'same-origin') {
    return new Response('Forbidden', { status: 403 });
  }
  if (originHeader && !isAllowedOrigin(originHeader)) {
    return new Response('Forbidden', { status: 403 });
  }
  if (refererHeader && !isAllowedOrigin(refererOrigin)) {
    return new Response('Forbidden', { status: 403 });
  }
  if (!originHeader && !refererHeader && secFetchSite !== 'same-origin') {
    return new Response('Forbidden', { status: 403 });
  }

  // Reconstitue et valide strictement le chemin demandé (ex: "dark_all/5/16/11@2x.png")
  const rawPath = params.catchall;
  const pathSegments = Array.isArray(rawPath)
    ? rawPath.join('/')
    : (rawPath || '');

  const match = TILE_PATH_RE.exec(pathSegments);
  if (!match) {
    return new Response('Chemin de tuile invalide', { status: 400 });
  }

  const z = Number.parseInt(match[2], 10);
  const x = Number.parseInt(match[3], 10);
  const y = Number.parseInt(match[4], 10);
  const maxCoord = 2 ** z;
  if (z < 0 || z > 19 || x < 0 || x >= maxCoord || y < 0 || y >= maxCoord) {
    return new Response('Coordonnées de tuile invalides', { status: 400 });
  }

  // Sous-domaines Carto CDN (a, b, c, d)
  const subdomains = ['a', 'b', 'c', 'd'];
  const subdomain = subdomains[Math.floor(Math.random() * subdomains.length)];

  // URL cible CartoDB
  const targetUrl = new URL(`https://${subdomain}.basemaps.cartocdn.com/${pathSegments}`);

  // Injection de la clé d'API secrète depuis les variables d'environnement Cloudflare
  if (env.CARTO_API_KEY) {
    const cleanKey = env.CARTO_API_KEY.trim();
    targetUrl.searchParams.set('key', cleanKey);
  }

  try {
    // Requête vers CartoDB avec mise en cache CDN Cloudflare (7 jours)
    const response = await fetch(targetUrl.toString(), {
      method,
      headers: {
        'User-Agent': 'CloudflarePages-TileProxy'
      },
      cf: {
        cacheTtl: 604800,
        cacheEverything: true
      }
    });

    // Configuration des en-têtes de cache pour le navigateur client
    const responseHeaders = new Headers(response.headers);
    if (env.CARTO_API_KEY && response.ok) {
      responseHeaders.set('Cache-Control', 'public, max-age=86400, s-maxage=604800');
    } else {
      responseHeaders.set('Cache-Control', 'no-store, no-cache, must-revalidate');
    }
    if (originHeader && isAllowedOrigin(originHeader)) {
      responseHeaders.set('Access-Control-Allow-Origin', originHeader);
    } else {
      responseHeaders.delete('Access-Control-Allow-Origin');
    }
    responseHeaders.set('Vary', 'Origin');

    return new Response(method === 'HEAD' ? null : response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: responseHeaders
    });
  } catch (error) {
    return new Response(`Erreur proxy tuiles: ${error.message}`, { status: 502 });
  }
}

