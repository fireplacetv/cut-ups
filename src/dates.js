// Local date and time stamps, shared by the Federal Register query and the
// export filename (#134). Local components, not toISOString(), which is UTC.

const twoDigits = n => String(n).padStart(2, '0');

/**
 * @param {Date} date
 * @returns {string} The local date as YYYY-MM-DD.
 */
export function formatLocalDate(date) {
  return `${date.getFullYear()}-${twoDigits(date.getMonth() + 1)}-${twoDigits(date.getDate())}`;
}

/**
 * @param {Date} date
 * @returns {string} The local time as HHMMSS, with no colons (they are not
 *   allowed in filenames on some platforms).
 */
export function formatLocalTime(date) {
  return `${twoDigits(date.getHours())}${twoDigits(date.getMinutes())}${twoDigits(date.getSeconds())}`;
}
