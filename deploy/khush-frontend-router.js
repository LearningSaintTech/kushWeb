// CloudFront Function (cloudfront-js-2.0), viewer-request, distribution E3P1WKGA41R1AA.
// admin.khushpehno.com   -> s3://khushpehno-frontend-992382660612/admin/
// admin-staging.khushpehno.com -> s3://khushpehno-frontend-992382660612/admin-staging/
// staging.khushpehno.com -> s3://khushpehno-frontend-992382660612/staging/
// khushpehno.com, www    -> s3://khushpehno-frontend-992382660612/web/
// Paths that are not static files are SPA routes and get index.html (same as the old nginx try_files).
// Main site only: /women and /men get their own HTML (same app, own link-preview tags) — built by
// kushWeb/seoSharePages.plugin.js.
var WEB_SHARE_PAGES = { "/women": "/women.html", "/women/": "/women.html", "/men": "/men.html", "/men/": "/men.html" };
// Main site only: short links that redirect elsewhere (302 so the target can change later).
var WEB_REDIRECTS = {
  "/whatsappchannel": "https://whatsapp.com/channel/0029Vb85Tcd8aKvN2m0CL020",
  "/whatsappchannel/": "https://whatsapp.com/channel/0029Vb85Tcd8aKvN2m0CL020",
};
var STATIC_EXT = {
  js: 1, mjs: 1, css: 1, map: 1, json: 1, txt: 1, xml: 1, webmanifest: 1, html: 1,
  png: 1, jpg: 1, jpeg: 1, gif: 1, webp: 1, avif: 1, svg: 1, ico: 1,
  woff: 1, woff2: 1, ttf: 1, otf: 1, mp4: 1, webm: 1, pdf: 1,
};

function handler(event) {
  var request = event.request;
  var host = request.headers.host ? request.headers.host.value.toLowerCase() : "";
  var prefix = "/web";
  if (host === "admin-staging.khushpehno.com") prefix = "/admin-staging";
  else if (host.indexOf("admin.") === 0) prefix = "/admin";
  else if (host === "staging.khushpehno.com") prefix = "/staging";

  var uri = request.uri;
  if (prefix === "/web" && WEB_REDIRECTS[uri.toLowerCase()]) {
    return {
      statusCode: 302,
      statusDescription: "Found",
      headers: {
        location: { value: WEB_REDIRECTS[uri.toLowerCase()] },
        "cache-control": { value: "no-cache" },
      },
    };
  }
  var lastSegment = uri.substring(uri.lastIndexOf("/") + 1);
  var dot = lastSegment.lastIndexOf(".");
  var ext = dot === -1 ? "" : lastSegment.substring(dot + 1).toLowerCase();
  if (prefix === "/web" && WEB_SHARE_PAGES[uri.toLowerCase()]) uri = WEB_SHARE_PAGES[uri.toLowerCase()];
  else if (!STATIC_EXT[ext]) uri = "/index.html";

  request.uri = prefix + uri;
  return request;
}
