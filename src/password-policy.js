const minimum = 8;
const maximum = 128;
export const passwordLengthHint = `От ${minimum} до ${maximum} символов`;
export const passwordLengthError = `Пароль должен содержать от ${minimum} до ${maximum} символов.`;

export function validPassword(value) {
  if (typeof value !== 'string' || value.length > maximum * 2 || /[\uD800-\uDFFF]/u.test(value)) return false;
  const length = Array.from(value).length;
  return length >= minimum && length <= maximum;
}
