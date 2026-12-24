// The letters each time zone is called by, as the zone database writes them (tzdata, in the public domain): its winter
// name and, where it has one, its summer name. The engine's own names cannot stand in: which zones have letters changes
// with its language data. A zone that is not here is called by its offset, as the database calls it.

const ZONES: Readonly<Record<string, string>> = {
  ACST: 'Australia/Darwin',
  'ACST/ACDT': 'Australia/Adelaide Australia/Broken_Hill Australia/Yancowinna',
  AEST: 'Australia/Brisbane Australia/Lindeman',
  'AEST/AEDT': 'Antarctica/Macquarie Australia/Canberra Australia/Currie Australia/Hobart Australia/Melbourne ' +
    'Australia/Sydney',
  'AKST/AKDT': 'America/Anchorage America/Juneau America/Metlakatla America/Nome America/Sitka America/Yakutat',
  AST: 'America/Anguilla America/Antigua America/Aruba America/Barbados America/Blanc-Sablon America/Curacao ' +
    'America/Dominica America/Grenada America/Guadeloupe America/Kralendijk America/Lower_Princes America/Marigot ' +
    'America/Martinique America/Montserrat America/Port_of_Spain America/Puerto_Rico America/Santo_Domingo ' +
    'America/St_Barthelemy America/St_Kitts America/St_Lucia America/St_Thomas America/St_Vincent America/Tortola ' +
    'America/Virgin',
  'AST/ADT': 'America/Glace_Bay America/Goose_Bay America/Halifax America/Moncton America/Thule Atlantic/Bermuda',
  AWST: 'Australia/Perth',
  CAT: 'Africa/Blantyre Africa/Bujumbura Africa/Gaborone Africa/Harare Africa/Juba Africa/Khartoum Africa/Kigali ' +
    'Africa/Lubumbashi Africa/Lusaka Africa/Maputo Africa/Windhoek',
  CET: 'Africa/Algiers Africa/Tunis',
  'CET/CEST': 'Africa/Ceuta Arctic/Longyearbyen Atlantic/Jan_Mayen CET Europe/Amsterdam Europe/Andorra Europe/Belgrade ' +
    'Europe/Berlin Europe/Bratislava Europe/Brussels Europe/Budapest Europe/Busingen Europe/Copenhagen ' +
    'Europe/Gibraltar Europe/Ljubljana Europe/Luxembourg Europe/Madrid Europe/Malta Europe/Monaco Europe/Oslo ' +
    'Europe/Paris Europe/Podgorica Europe/Prague Europe/Rome Europe/San_Marino Europe/Sarajevo Europe/Skopje ' +
    'Europe/Stockholm Europe/Tirane Europe/Vaduz Europe/Vatican Europe/Vienna Europe/Warsaw Europe/Zagreb ' +
    'Europe/Zurich',
  CST: 'America/Bahia_Banderas America/Belize America/Chihuahua America/Costa_Rica America/El_Salvador ' +
    'America/Guatemala America/Managua America/Merida America/Mexico_City America/Monterrey America/Regina ' +
    'America/Swift_Current America/Tegucigalpa Asia/Chongqing Asia/Harbin Asia/Macau Asia/Shanghai Asia/Taipei',
  'CST/CDT': 'America/Chicago America/Havana America/Indiana/Knox America/Indiana/Tell_City America/Matamoros ' +
    'America/Menominee America/North_Dakota/Beulah America/North_Dakota/Center America/North_Dakota/New_Salem ' +
    'America/Ojinaga America/Rainy_River America/Rankin_Inlet America/Resolute America/Winnipeg CST6CDT',
  ChST: 'Pacific/Guam Pacific/Saipan',
  EAT: 'Africa/Addis_Ababa Africa/Asmara Africa/Dar_es_Salaam Africa/Djibouti Africa/Kampala Africa/Mogadishu ' +
    'Africa/Nairobi Indian/Antananarivo Indian/Comoro Indian/Mayotte',
  EET: 'Africa/Tripoli Europe/Kaliningrad',
  'EET/EEST': 'Africa/Cairo Asia/Beirut Asia/Famagusta Asia/Gaza Asia/Hebron Asia/Nicosia EET Europe/Athens ' +
    'Europe/Bucharest Europe/Chisinau Europe/Helsinki Europe/Kyiv Europe/Mariehamn Europe/Nicosia Europe/Riga ' +
    'Europe/Sofia Europe/Tallinn Europe/Tiraspol Europe/Vilnius',
  EST: 'America/Atikokan America/Cancun America/Cayman America/Coral_Harbour America/Jamaica America/Panama EST',
  'EST/EDT': 'America/Detroit America/Grand_Turk America/Indiana/Indianapolis America/Indiana/Marengo ' +
    'America/Indiana/Petersburg America/Indiana/Vevay America/Indiana/Vincennes America/Indiana/Winamac ' +
    'America/Iqaluit America/Kentucky/Louisville America/Kentucky/Monticello America/Montreal America/Nassau ' +
    'America/New_York America/Nipigon America/Pangnirtung America/Port-au-Prince America/Thunder_Bay ' +
    'America/Toronto EST5EDT',
  GMT: 'Africa/Abidjan Africa/Accra Africa/Bamako Africa/Banjul Africa/Bissau Africa/Conakry Africa/Dakar ' +
    'Africa/Freetown Africa/Lome Africa/Monrovia Africa/Nouakchott Africa/Ouagadougou Africa/Sao_Tome ' +
    'Africa/Timbuktu America/Danmarkshavn Atlantic/Reykjavik Atlantic/St_Helena Etc/GMT Etc/GMT+0 Etc/GMT-0 ' +
    'Etc/GMT0 Etc/Greenwich GMT',
  'GMT/BST': 'Europe/Belfast Europe/Guernsey Europe/Isle_of_Man Europe/Jersey Europe/London',
  'GMT/IST': 'Europe/Dublin',
  HKT: 'Asia/Hong_Kong',
  HST: 'HST Pacific/Honolulu Pacific/Johnston',
  'HST/HDT': 'America/Adak America/Atka',
  IST: 'Asia/Kolkata',
  'IST/IDT': 'Asia/Jerusalem Asia/Tel_Aviv',
  JST: 'Asia/Tokyo',
  KST: 'Asia/Pyongyang Asia/Seoul',
  'MET/MEST': 'MET',
  MSK: 'Europe/Kirov Europe/Moscow Europe/Simferopol Europe/Volgograd',
  MST: 'America/Creston America/Dawson America/Dawson_Creek America/Fort_Nelson America/Hermosillo America/Mazatlan ' +
    'America/Phoenix America/Whitehorse MST',
  'MST/MDT': 'America/Boise America/Cambridge_Bay America/Ciudad_Juarez America/Denver America/Edmonton America/Inuvik ' +
    'America/Shiprock America/Yellowknife MST7MDT',
  'NST/NDT': 'America/St_Johns',
  'NZST/NZDT': 'Antarctica/McMurdo Pacific/Auckland',
  PKT: 'Asia/Karachi',
  PST: 'Asia/Manila',
  'PST/PDT': 'America/Ensenada America/Los_Angeles America/Santa_Isabel America/Tijuana America/Vancouver PST8PDT',
  SAST: 'Africa/Johannesburg Africa/Maseru Africa/Mbabane',
  SST: 'Pacific/Midway Pacific/Pago_Pago Pacific/Samoa',
  UTC: 'Etc/UCT Etc/UTC Etc/Universal Etc/Zulu UTC',
  WAT: 'Africa/Bangui Africa/Brazzaville Africa/Douala Africa/Kinshasa Africa/Lagos Africa/Libreville Africa/Luanda ' +
    'Africa/Malabo Africa/Ndjamena Africa/Niamey Africa/Porto-Novo',
  'WET/WEST': 'Atlantic/Canary Atlantic/Faroe Atlantic/Madeira Europe/Lisbon WET',
  WIB: 'Asia/Jakarta Asia/Pontianak',
  WIT: 'Asia/Jayapura',
  WITA: 'Asia/Makassar'
}

let byZone: Map<string, readonly string[]> | undefined

/** `[winter, summer]`, the same twice for a zone with one name; undefined for a zone called by its offset. */
export function lettersOf (zone: string): readonly [winter: string, summer: string] | undefined {
  byZone ??= new Map(Object.entries(ZONES).flatMap(([names, zones]) => zones.split(' ').map((each) => [each, names.split('/')] as const)))
  const names = byZone.get(zone)
  return names === undefined ? undefined : [names[0]!, names[1] ?? names[0]!]
}
