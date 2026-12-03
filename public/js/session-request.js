function sessionRequest(url, options = {}) {
    const headers = new Headers(options.headers);
    headers.set('X-CSRF-Token', document.querySelector('meta[name="csrf-token"]').content);
    return fetch(url, { ...options, headers });
}
