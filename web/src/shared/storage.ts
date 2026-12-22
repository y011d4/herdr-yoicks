/** localStorage's `key` as JSON, when of `none`'s kind (an object or an array), else `none`: what this device kept may be
 *  missing, junk, or another shape (a number would make `in` and a spread throw). */
export function stored<T extends object>(key: string, none: T): T {
  try {
    const v = JSON.parse(localStorage.getItem(key)!); // a missing key parses as null, whose prototype throws
    if (Object.getPrototypeOf(v) === Object.getPrototypeOf(none)) return v;
  } catch {
    /* none */
  }
  return none;
}
