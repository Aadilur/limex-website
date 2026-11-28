export function isApiRequest(requestUrl = "/") {
  let pathname = requestUrl;
  try {
    pathname = new URL(requestUrl, "http://hostinger.local").pathname;
  } catch {
    pathname = requestUrl.split("?", 1)[0] || "/";
  }
  return pathname === "/api" || pathname.startsWith("/api/");
}

export function dispatchRequest(requestUrl, apiHandler, pageHandler) {
  return isApiRequest(requestUrl) ? apiHandler : pageHandler;
}
