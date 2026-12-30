// Support browser installation without retaining judging or account data on disk.
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || request.mode !== 'navigate') return;
  const url = new URL(request.url);
  if (url.origin === self.location.origin && url.pathname === '/' && !url.search) {
    event.respondWith(fetch(request));
  }
});
