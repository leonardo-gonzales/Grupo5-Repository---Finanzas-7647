export const modoCompartido =
  typeof document !== 'undefined' && !!document.querySelector('meta[name="tortishop-api"]');

export async function solicitarOperacion<T>(
  ruta: string,
  method: string,
  body?: unknown,
): Promise<T> {
  const key = 'tortishop.api.session';
  const token = sessionStorage.getItem(key);
  const response = await fetch('/api' + ruta, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw Error(data.error || 'No se pudo completar la operación');
  if (ruta === '/login') sessionStorage.setItem(key, data.token);
  if (ruta === '/logout') sessionStorage.removeItem(key);
  return data as T;
}
