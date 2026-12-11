import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import seoSharePagesPlugin from './seoSharePages.plugin.js'

function metaPixelHtmlPlugin(pixelId) {
  if (!pixelId) return null

  const snippet = `
    <!-- Meta Pixel Code -->
    <script>
      !function(f,b,e,v,n,t,s)
      {if(f.fbq)return;n=f.fbq=function(){n.callMethod?
      n.callMethod.apply(n,arguments):n.queue.push(arguments)};
      if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';
      n.queue=[];t=b.createElement(e);t.async=!0;
      t.src=v;s=b.getElementsByTagName(e)[0];
      s.parentNode.insertBefore(t,s)}(window, document,'script',
      'https://connect.facebook.net/en_US/fbevents.js');
      fbq('set', 'autoConfig', false, '${pixelId}');
      fbq('init', '${pixelId}');
      fbq('track', 'PageView');
      window.__KHUSH_META_PIXEL_ID__ = '${pixelId}';
    </script>
    <noscript>
      <img height="1" width="1" style="display:none" alt=""
        src="https://www.facebook.com/tr?id=${pixelId}&ev=PageView&noscript=1" />
    </noscript>
    <!-- End Meta Pixel Code -->
  `

  return {
    name: 'inject-meta-pixel',
    transformIndexHtml(html) {
      return html.replace('</head>', `${snippet}\n  </head>`)
    },
  }
}

function openaiPixelHtmlPlugin(pixelId, { debug = false } = {}) {
  if (!pixelId) return null

  const snippet = `
    <!-- OpenAI Ads Measurement Pixel -->
    <script>
      !function(w,d,s,u){if(w.oaiq)return;var q=function(){q.q.push(arguments)};q.q=[];w.oaiq=q;var j=d.createElement(s);j.async=1;j.src=u;var f=d.getElementsByTagName(s)[0];if(f&&f.parentNode){f.parentNode.insertBefore(j,f)}else if(d.head){d.head.appendChild(j)}}(window,document,"script","https://bzrcdn.openai.com/sdk/oaiq.min.js");
      oaiq("init",{pixelId:"${pixelId}"${debug ? ',debug:true' : ''}});
      window.__KHUSH_OPENAI_PIXEL_ID__ = '${pixelId}';
    </script>
    <!-- End OpenAI Ads Measurement Pixel -->
  `

  return {
    name: 'inject-openai-pixel',
    transformIndexHtml(html) {
      return html.replace('</head>', `${snippet}\n  </head>`)
    },
  }
}

function resolveApiOrigin(env) {
  const raw = String(env.VITE_API_URL || '').trim();
  if (!raw) return '';
  try {
    const url = new URL(raw.replace(/\/api\/?$/, '') || raw);
    return url.origin;
  } catch {
    return '';
  }
}

/** Insert VITE_API_URL / asset origins into CSP connect-src so fetches are not blocked. */
function cspApiConnectSrcPlugin(origins) {
  const extra = [...new Set((origins || []).filter(Boolean))]
  if (!extra.length) return null
  return {
    name: 'csp-api-connect-src',
    transformIndexHtml(html) {
      const marker = "connect-src 'self' ws: wss:"
      if (!html.includes(marker)) return html
      let out = html
      for (const origin of extra) {
        if (!out.includes(origin)) {
          out = out.replace(marker, `${marker}\n      ${origin}`)
        }
      }
      return out
    },
  }
}

function resolveBuildAppEnv(env, mode) {
  const v = String(env.VITE_APP_ENV ?? '').toLowerCase().trim()
  if (v === 'dev' || v === 'development') return 'dev'
  if (v === 'prod' || v === 'production') return 'prod'
  return mode === 'development' ? 'dev' : 'prod'
}

/**
 * DEV-only: proxy Browser → Vite → S3 PUT so local community uploads work when
 * the bucket CORS does not yet allow localhost (see FAST_UPLOAD_E2E Step C).
 * Client sends PUT /__dev/s3-put with header x-s3-upload-url=<presigned URL>.
 */
function s3DevPutProxyPlugin() {
  return {
    name: 's3-dev-put-proxy',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const path = req.url?.split('?')[0]
        if (path !== '/__dev/s3-put') return next()

        if (req.method === 'OPTIONS') {
          res.statusCode = 204
          res.end()
          return
        }

        if (req.method !== 'PUT') {
          res.statusCode = 405
          res.setHeader('Allow', 'PUT, OPTIONS')
          res.end('Method Not Allowed')
          return
        }

        const target = req.headers['x-s3-upload-url']
        if (!target || typeof target !== 'string') {
          res.statusCode = 400
          res.end('Missing x-s3-upload-url')
          return
        }

        let parsed
        try {
          parsed = new URL(target)
        } catch {
          res.statusCode = 400
          res.end('Invalid x-s3-upload-url')
          return
        }

        const host = parsed.hostname
        const allowed =
          /\.amazonaws\.com$/i.test(host) ||
          /^s3[.-]/i.test(host) ||
          /\.cloudfront\.net$/i.test(host)
        if (!allowed) {
          res.statusCode = 403
          res.end('Host not allowed for S3 proxy')
          return
        }

        const chunks = []
        for await (const chunk of req) chunks.push(chunk)
        const body = Buffer.concat(chunks)

        const forwardHeaders = {}
        if (req.headers['content-type']) {
          forwardHeaders['Content-Type'] = req.headers['content-type']
        }
        if (req.headers['cache-control']) {
          forwardHeaders['Cache-Control'] = req.headers['cache-control']
        }
        for (const [key, value] of Object.entries(req.headers)) {
          if (/^x-amz-/i.test(key) && value != null) {
            forwardHeaders[key] = Array.isArray(value) ? value.join(',') : value
          }
        }

        try {
          const upstream = await fetch(target, {
            method: 'PUT',
            headers: forwardHeaders,
            body,
          })
          const etag = upstream.headers.get('etag')
          res.statusCode = upstream.status
          if (etag) res.setHeader('ETag', etag)
          const text = await upstream.text()
          res.end(text)
        } catch (err) {
          console.error('[kushWeb] S3 DEV proxy failed', err?.message || err)
          res.statusCode = 502
          res.end(String(err?.message || 'S3 proxy failed'))
        }
      })
    },
  }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const pixelId = env.VITE_META_PIXEL_ID || ''
  const metaPixelPlugin = metaPixelHtmlPlugin(pixelId)
  const openaiPixelId = env.VITE_OPENAI_PIXEL_ID || 'B5BpwStkMHiJRu9GW1yKWf'
  const openaiPixelPlugin = openaiPixelHtmlPlugin(openaiPixelId, {
    debug: mode === 'development',
  })
  const apiOrigin = resolveApiOrigin(env)
  
  
  const exposeDevServerOnLan = env.VITE_DEV_LAN === 'true'
  const isProdApp = resolveBuildAppEnv(env, mode) === 'prod'
  const s3DevProxyOff =
    String(env.VITE_S3_DEV_PROXY ?? 'true').toLowerCase() === 'false'
  const pinggyBypassHeaders = /pinggy\.(net|link|online|io)/i.test(apiOrigin)
    ? { 'X-Pinggy-No-Screen': '1' }
    : undefined

  /**
   * Prod auth sets refreshToken with Secure (+ maybe Domain). Via Vite → http://localhost
   * the browser drops Secure cookies, so refresh fails and the user looks "logged out".
   * Rewrite Set-Cookie for local HTTP only.
   */
  function rewriteProxiedAuthCookies(proxyRes) {
    const raw = proxyRes.headers?.['set-cookie']
    if (!raw) return
    const list = Array.isArray(raw) ? raw : [raw]
    proxyRes.headers['set-cookie'] = list.map((cookie) =>
      String(cookie)
        .replace(/;\s*Secure/gi, '')
        .replace(/;\s*Domain=[^;]*/gi, '')
        .replace(/;\s*SameSite=None/gi, '; SameSite=Lax'),
    )
  }

  function withLocalCookieRewrite(proxyOpts) {
    return {
      ...proxyOpts,
      cookieDomainRewrite: '',
      configure: (proxy) => {
        proxy.on('proxyRes', rewriteProxiedAuthCookies)
      },
    }
  }

  const devProxy = {
    ...(apiOrigin
      ? {
          '/api': withLocalCookieRewrite({
            target: apiOrigin,
            changeOrigin: true,
            ...(pinggyBypassHeaders ? { headers: pinggyBypassHeaders } : {}),
          }),
          '/socket.io': withLocalCookieRewrite({
            target: apiOrigin,
            changeOrigin: true,
            ws: true,
            ...(pinggyBypassHeaders ? { headers: pinggyBypassHeaders } : {}),
          }),
        }
      : {}),
    '/api-postal': {
      target: 'https://api.postalpincode.in',
      changeOrigin: true,
      rewrite: (path) => path.replace(/^\/api-postal/, ''),
    },
  }

    console.log("🔥 VITE_API_URL =", env.VITE_API_URL)
console.log("🔥 apiOrigin =", apiOrigin)
console.log("🔥 devProxy =", devProxy)

  if (mode === 'development' && !apiOrigin) {
    console.warn(
      '[kushWeb] VITE_API_URL is not set — dev /api proxy disabled. Add it to .env.',
    )
  }
  if (mode === 'development' && !s3DevProxyOff) {
    console.info(
      '[kushWeb] S3 DEV PUT proxy enabled at /__dev/s3-put (set VITE_S3_DEV_PROXY=false to use direct browser→S3).',
    )
  }

  return {
    plugins: [
      tailwindcss(),
      react(),
      seoSharePagesPlugin(),
      cspApiConnectSrcPlugin([
        apiOrigin,
        resolveApiOrigin({ VITE_API_URL: env.VITE_ASSET_URL }),
        'https://*.amazonaws.com',
        'https://*.s3.amazonaws.com',
        'https://s3.ap-south-1.amazonaws.com',
        'https://*.s3.ap-south-1.amazonaws.com',
        'https://d2efmszmuu4pfy.cloudfront.net',
        'https://*.cloudfront.net',
      ]),
      metaPixelPlugin,
      openaiPixelPlugin,
      mode === 'development' && !s3DevProxyOff ? s3DevPutProxyPlugin() : null,
    ].filter(Boolean),
    esbuild: {
      drop: isProdApp ? ['console', 'debugger'] : [],
    },
    server: {
      host: exposeDevServerOnLan ? '0.0.0.0' : 'localhost',
      port: 5174,
      ...(devProxy ? { proxy: devProxy } : {}),
    },
    preview: {
      host: exposeDevServerOnLan ? '0.0.0.0' : 'localhost',
      port: 5174,
    },
  }
})
