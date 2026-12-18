// Lets components that live outside the router (e.g. the support chat widget) navigate in-app.
let routerRef = null

export function registerRouter(router) {
  routerRef = router
}

export function appNavigate(to) {
  if (routerRef) return routerRef.navigate(to)
  window.location.assign(to)
}
