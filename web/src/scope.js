// Bind every tab to a stable account for its complete lifetime, including async callbacks.
export const scope = location.pathname.match(/^\/w\/[a-f0-9-]{36}(?=\/)/)?.[0] || ''
