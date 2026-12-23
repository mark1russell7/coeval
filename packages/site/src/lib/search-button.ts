/** The changes of the search button of Starlight: the text to find, and the text in its place. */
const CHANGES: readonly (readonly [find: RegExp, put: string])[] = [
  // The fixed name goes out, thus the text of the button is its name.
  [/(<button\b[^>]*\bdata-open-modal\b[^>]*?)\s+aria-label="[^"]*"/, "$1"],
  // A narrow button shows only its icon. The word stays in it for a screen reader.
  [/<span class="sl-hidden md:sl-block" aria-hidden="true"([^>]*)>/, '<span class="ce-search-word"$1>'],
  // The space keeps the two keys apart in the name.
  [/(<\/kbd>)(<kbd\b)/, "$1 $2"],
];

/**
 * This function makes the text of the search button its name. Starlight gives the button the fixed name "Search", and the
 * button also shows the keys "Ctrl K". A name that does not hold the text on the screen is a fault for a voice command.
 *
 * @param html - The HTML of the search component of Starlight.
 * @returns The HTML with the changes.
 * @throws An error when the HTML has no place for a change. Thus a new version of Starlight stops the build.
 */
export function nameSearchButton(html: string): string {
  return CHANGES.reduce((text, [find, put]) => {
    if (!find.test(text)) throw new Error(`The search button of Starlight changed: ${String(find)} finds nothing.`);
    return text.replace(find, put);
  }, html);
}
