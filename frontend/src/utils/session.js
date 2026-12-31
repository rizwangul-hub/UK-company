/**
 * The sign-in itself is in a protected cookie that page scripts cannot read. A token is kept here only while
 * the website and the API are on two different sites, where browsers block that cookie.
 */
export const saveSession = ({ token, user }) => {
  if (token) localStorage.setItem('token', token);
  else localStorage.removeItem('token');
  localStorage.setItem('user', JSON.stringify(user));
};

export const clearSession = () => {
  localStorage.removeItem('token');
  localStorage.removeItem('user');
};

/** A number for this browser, so the server can report a sign-in from a new one. It opens nothing by itself. */
const deviceId = () => {
  let id = localStorage.getItem('device_id');
  if (!id) {
    id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
    localStorage.setItem('device_id', id);
  }
  return id;
};

export const signInDetails = () => ({ deviceId: deviceId(), framed: window.self !== window.top });
