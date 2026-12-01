// Адрес клиента для лимитов и журнала.
//
// Заголовок X-Forwarded-For формируется цепочкой: клиент может прислать свой
// (поддельный), наш прокси дописывает настоящий адрес В КОНЕЦ. Поэтому читаем
// справа налево и берём первый недоверенный адрес; первый слева — это то, что
// прислал клиент, и доверять ему нельзя (раньше именно он и попадал в лимит).

/**
 * @param {string} socketAddress адрес сокета
 * @param {string|undefined} forwardedHeader значение X-Forwarded-For
 * @param {(address: string) => boolean} isTrustedProxy доверенный ли адрес
 * @returns {string} адрес клиента
 */
export function clientIpFrom(socketAddress, forwardedHeader, isTrustedProxy) {
  const socket = String(socketAddress ?? '').trim() || 'unknown';
  if (!isTrustedProxy(socket)) return socket;
  const chain = String(forwardedHeader ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  if (!chain.length) return socket;
  for (let index = chain.length - 1; index >= 0; index -= 1) {
    if (!isTrustedProxy(chain[index])) return chain[index];
  }
  // Вся цепочка из доверенных адресов: ближайший к нам всё равно информативнее.
  return chain[chain.length - 1] ?? socket;
}
