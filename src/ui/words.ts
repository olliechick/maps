/** "the cycle path", but "Oxford Terrace": add an article only before lowercase names. */
export function the(name: string): string {
  return /^(the|a|an)\s/i.test(name) || /^[A-Z0-9]/.test(name) ? name : `the ${name}`;
}

export const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
