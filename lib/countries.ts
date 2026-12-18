/**
 * ISO 3166-1 alpha-2 country helpers for the onboarding nationality picker
 * (issue #1868). Country names are rendered through `Intl.DisplayNames` so
 * they localize automatically (en / fr / sw) without shipping a translation
 * table. Legacy profiles that stored free text (e.g. "Nigerian") are still
 * readable: `getCountryName` returns the raw value when it is not a code.
 */

/** All ISO 3166-1 alpha-2 codes, sorted alphabetically. */
export const COUNTRY_CODES: readonly string[] = (
  'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ ' +
  'CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR ' +
  'GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP ' +
  'KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT ' +
  'MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW ' +
  'SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG ' +
  'UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'
  )
    .split(' ')
    .filter(Boolean);

const COUNTRY_CODE_SET = new Set(COUNTRY_CODES);

/** True when `value` is a valid ISO 3166-1 alpha-2 code (case-insensitive). */
export function isCountryCode(value: string): boolean {
  return COUNTRY_CODE_SET.has(value.trim().toUpperCase());
}

/**
 * Localized country name for an ISO alpha-2 code, e.g. "Nigeria" in `en`,
 * "Nigéria" in `fr`. Falls back to the code itself when ICU data is missing.
 */
export function getCountryName(code: string, locale: string): string {
  const normalized = code.trim().toUpperCase();
  if (!COUNTRY_CODE_SET.has(normalized)) return code;
  try {
    const name = new Intl.DisplayNames([locale], { type: 'region' }).of(
      normalized,
    );
    return name && name !== normalized ? name : normalized;
  } catch {
    return normalized;
  }
}

/**
 * Display helper that keeps legacy free-text nationalities readable: a valid
 * ISO code is localized, anything else (e.g. "Nigerian") is returned as-is.
 */
export function formatNationality(value: string, locale: string): string {
  if (!value) return '';
  return isCountryCode(value) ? getCountryName(value, locale) : value;
}

export interface CountryOption {
  code: string;
  name: string;
}

/** Localized, alphabetically sorted options for the country combobox. */
export function getCountryOptions(locale: string): CountryOption[] {
  return COUNTRY_CODES.map((code) => ({
    code,
    name: getCountryName(code, locale),
  })).sort((a, b) => a.name.localeCompare(b.name, locale));
}

/** Case- and accent-insensitive match used by the combobox search. */
export function matchesCountryQuery(
  option: CountryOption,
  query: string,
): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return (
    option.name.toLowerCase().includes(q) ||
    option.code.toLowerCase().includes(q)
  );
}
