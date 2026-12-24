// Indian keyboards type digits in their own script: Devanagari (Hindi,
// Marathi) "९८७६५४३२१०" is a phone number like any other, and "४४००१०" a PIN
// code. Converted to 0-9 before either is read. Bengali, Gujarati, Gurmukhi,
// Kannada, Malayalam, Odia, Tamil and Telugu digits too.
const INDIC_DIGIT_ZEROS = [0x0966, 0x09e6, 0x0a66, 0x0ae6, 0x0b66, 0x0be6, 0x0c66, 0x0ce6, 0x0d66];
export function toAsciiDigits(value: string): string {
  return value.replace(/[\u0966-\u096f\u09e6-\u09ef\u0a66-\u0a6f\u0ae6-\u0aef\u0b66-\u0b6f\u0be6-\u0bef\u0c66-\u0c6f\u0ce6-\u0cef\u0d66-\u0d6f]/g, (ch) => {
    const code = ch.charCodeAt(0);
    const zero = INDIC_DIGIT_ZEROS.find((z) => code >= z && code <= z + 9)!;
    return String(code - zero);
  });
}
