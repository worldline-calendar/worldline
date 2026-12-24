// Airports by IATA code → city and time zone, for flights typed as printed on a ticket ("YYZ 6:40pm → LHR 6:55am").
// Built in (no lookups over the network): the world's busy airports, grouped by zone. Each entry is "CODE City".
const BY_ZONE: Record<string, string> = {
  // ---- Canada
  'America/Toronto': 'YYZ Toronto,YTZ Toronto,YOW Ottawa,YUL Montreal,YQB Quebec City,YHM Hamilton,YKF Waterloo,YXU London (Ontario),YGK Kingston (Ontario),YQT Thunder Bay,YSB Sudbury',
  'America/Halifax': 'YHZ Halifax,YFC Fredericton,YQM Moncton,YSJ Saint John,YYG Charlottetown',
  'America/St_Johns': "YYT St. John's",
  'America/Winnipeg': 'YWG Winnipeg',
  'America/Regina': 'YQR Regina,YXE Saskatoon',
  'America/Edmonton': 'YYC Calgary,YEG Edmonton',
  'America/Vancouver': 'YVR Vancouver,YYJ Victoria,YLW Kelowna,YXS Prince George,YXX Abbotsford',
  'America/Whitehorse': 'YXY Whitehorse',
  'America/Yellowknife': 'YZF Yellowknife',
  // ---- United States
  'America/New_York':
    'JFK New York,LGA New York,EWR Newark,BOS Boston,PHL Philadelphia,DCA Washington,IAD Washington,BWI Baltimore,ATL Atlanta,MIA Miami,FLL Fort Lauderdale,MCO Orlando,TPA Tampa,RSW Fort Myers,PBI West Palm Beach,JAX Jacksonville,CLT Charlotte,RDU Raleigh,DTW Detroit,CLE Cleveland,CMH Columbus,CVG Cincinnati,PIT Pittsburgh,BUF Buffalo,ROC Rochester,SYR Syracuse,ALB Albany,BDL Hartford,PVD Providence,PWM Portland (Maine),BTV Burlington,RIC Richmond,ORF Norfolk,SAV Savannah,CHS Charleston,IND Indianapolis,SDF Louisville',
  'America/Chicago':
    "ORD Chicago,MDW Chicago,DFW Dallas,DAL Dallas,IAH Houston,HOU Houston,AUS Austin,SAT San Antonio,MSP Minneapolis,STL St. Louis,MCI Kansas City,MSY New Orleans,BNA Nashville,MEM Memphis,MKE Milwaukee,OMA Omaha,OKC Oklahoma City,TUL Tulsa,DSM Des Moines,MSN Madison,BHM Birmingham",
  'America/Denver': 'DEN Denver,SLC Salt Lake City,ABQ Albuquerque,BOI Boise,COS Colorado Springs,JAC Jackson Hole,BZN Bozeman',
  'America/Phoenix': 'PHX Phoenix,TUS Tucson',
  'America/Los_Angeles': 'LAX Los Angeles,BUR Burbank,LGB Long Beach,SNA Orange County,ONT Ontario (California),SFO San Francisco,OAK Oakland,SJC San Jose,SMF Sacramento,SAN San Diego,SEA Seattle,PDX Portland,LAS Las Vegas,RNO Reno,PSP Palm Springs,SBA Santa Barbara',
  'America/Anchorage': 'ANC Anchorage,FAI Fairbanks',
  'Pacific/Honolulu': 'HNL Honolulu,OGG Maui,KOA Kona,LIH Kauai',
  // ---- Mexico, Caribbean, Central & South America
  'America/Mexico_City': 'MEX Mexico City,GDL Guadalajara,MTY Monterrey,OAX Oaxaca,BJX León,PVR Puerto Vallarta',
  'America/Cancun': 'CUN Cancún',
  'America/Mazatlan': 'SJD Los Cabos,MZT Mazatlán',
  'America/Tijuana': 'TIJ Tijuana',
  'America/Havana': 'HAV Havana,VRA Varadero',
  'America/Jamaica': 'MBJ Montego Bay,KIN Kingston',
  'America/Santo_Domingo': 'PUJ Punta Cana,SDQ Santo Domingo',
  'America/Puerto_Rico': 'SJU San Juan',
  'America/Barbados': 'BGI Barbados',
  'America/Nassau': 'NAS Nassau',
  'America/Costa_Rica': 'SJO San José (Costa Rica),LIR Liberia (Costa Rica)',
  'America/Panama': 'PTY Panama City',
  'America/Guatemala': 'GUA Guatemala City',
  'America/Bogota': 'BOG Bogotá,MDE Medellín,CTG Cartagena,CLO Cali',
  'America/Lima': 'LIM Lima,CUZ Cusco',
  'America/Guayaquil': 'UIO Quito,GYE Guayaquil',
  'America/Santiago': 'SCL Santiago',
  'America/Argentina/Buenos_Aires': 'EZE Buenos Aires,AEP Buenos Aires,COR Córdoba (Argentina),MDZ Mendoza',
  'America/Sao_Paulo': 'GRU São Paulo,CGH São Paulo,VCP Campinas,GIG Rio de Janeiro,SDU Rio de Janeiro,BSB Brasília,CNF Belo Horizonte,POA Porto Alegre,CWB Curitiba,FLN Florianópolis,SSA Salvador,REC Recife,FOR Fortaleza',
  'America/Manaus': 'MAO Manaus',
  'America/Montevideo': 'MVD Montevideo',
  'America/La_Paz': 'LPB La Paz,VVI Santa Cruz',
  'America/Caracas': 'CCS Caracas',
  // ---- Europe
  'Atlantic/Reykjavik': 'KEF Reykjavík',
  'Europe/London': 'LHR London,LGW London,STN London,LTN London,LCY London,MAN Manchester,BHX Birmingham,EDI Edinburgh,GLA Glasgow,BRS Bristol,NCL Newcastle,LPL Liverpool,ABZ Aberdeen,BFS Belfast,EMA East Midlands,LBA Leeds',
  'Europe/Dublin': 'DUB Dublin,SNN Shannon,ORK Cork',
  'Europe/Lisbon': 'LIS Lisbon,OPO Porto,FAO Faro',
  'Atlantic/Madeira': 'FNC Madeira',
  'Atlantic/Azores': 'PDL Ponta Delgada',
  'Atlantic/Canary': 'LPA Gran Canaria,TFS Tenerife,TFN Tenerife,ACE Lanzarote,FUE Fuerteventura',
  'Europe/Madrid': 'MAD Madrid,BCN Barcelona,AGP Málaga,PMI Palma de Mallorca,VLC Valencia,SVQ Seville,ALC Alicante,BIO Bilbao,IBZ Ibiza,ODB Córdoba (Spain)',
  'Europe/Paris': 'CDG Paris,ORY Paris,BVA Paris,NCE Nice,LYS Lyon,MRS Marseille,TLS Toulouse,BOD Bordeaux,NTE Nantes',
  'Europe/Brussels': 'BRU Brussels,CRL Brussels',
  'Europe/Amsterdam': 'AMS Amsterdam,EIN Eindhoven,RTM Rotterdam',
  'Europe/Luxembourg': 'LUX Luxembourg',
  'Europe/Berlin': 'BER Berlin,FRA Frankfurt,MUC Munich,HAM Hamburg,DUS Düsseldorf,CGN Cologne,STR Stuttgart,HAJ Hanover,NUE Nuremberg,LEJ Leipzig,DRS Dresden,BRE Bremen',
  'Europe/Zurich': 'ZRH Zurich,GVA Geneva,BSL Basel',
  'Europe/Vienna': 'VIE Vienna,SZG Salzburg,INN Innsbruck',
  'Europe/Rome': 'FCO Rome,CIA Rome,MXP Milan,LIN Milan,BGY Milan Bergamo,VCE Venice,NAP Naples,BLQ Bologna,FLR Florence,PSA Pisa,TRN Turin,CTA Catania,PMO Palermo,BRI Bari,CAG Cagliari',
  'Europe/Malta': 'MLA Malta',
  'Europe/Copenhagen': 'CPH Copenhagen,BLL Billund',
  'Europe/Oslo': 'OSL Oslo,BGO Bergen,TRD Trondheim,TOS Tromsø',
  'Europe/Stockholm': 'ARN Stockholm,GOT Gothenburg',
  'Europe/Helsinki': 'HEL Helsinki',
  'Europe/Tallinn': 'TLL Tallinn',
  'Europe/Riga': 'RIX Riga',
  'Europe/Vilnius': 'VNO Vilnius',
  'Europe/Warsaw': 'WAW Warsaw,KRK Kraków,GDN Gdańsk,WRO Wrocław',
  'Europe/Prague': 'PRG Prague',
  'Europe/Budapest': 'BUD Budapest',
  'Europe/Bratislava': 'BTS Bratislava',
  'Europe/Ljubljana': 'LJU Ljubljana',
  'Europe/Zagreb': 'ZAG Zagreb,SPU Split,DBV Dubrovnik',
  'Europe/Belgrade': 'BEG Belgrade',
  'Europe/Bucharest': 'OTP Bucharest',
  'Europe/Sofia': 'SOF Sofia',
  'Europe/Athens': 'ATH Athens,SKG Thessaloniki,HER Heraklion,JTR Santorini,JMK Mykonos,RHO Rhodes,CFU Corfu',
  'Asia/Nicosia': 'LCA Larnaca,PFO Paphos',
  'Europe/Istanbul': 'IST Istanbul,SAW Istanbul,ESB Ankara,AYT Antalya,ADB Izmir',
  'Europe/Kyiv': 'KBP Kyiv',
  'Europe/Moscow': 'SVO Moscow,DME Moscow,LED St. Petersburg',
  // ---- Middle East & Africa
  'Asia/Dubai': 'DXB Dubai,DWC Dubai,AUH Abu Dhabi,SHJ Sharjah',
  'Asia/Qatar': 'DOH Doha',
  'Asia/Bahrain': 'BAH Bahrain',
  'Asia/Kuwait': 'KWI Kuwait',
  'Asia/Muscat': 'MCT Muscat',
  'Asia/Riyadh': 'RUH Riyadh,JED Jeddah,DMM Dammam',
  'Asia/Jerusalem': 'TLV Tel Aviv',
  'Asia/Amman': 'AMM Amman',
  'Asia/Beirut': 'BEY Beirut',
  'Asia/Tehran': 'IKA Tehran',
  'Africa/Cairo': 'CAI Cairo,HRG Hurghada,SSH Sharm el-Sheikh',
  'Africa/Casablanca': 'CMN Casablanca,RAK Marrakesh',
  'Africa/Tunis': 'TUN Tunis',
  'Africa/Algiers': 'ALG Algiers',
  'Africa/Lagos': 'LOS Lagos,ABV Abuja',
  'Africa/Accra': 'ACC Accra',
  'Africa/Dakar': 'DSS Dakar',
  'Africa/Addis_Ababa': 'ADD Addis Ababa',
  'Africa/Nairobi': 'NBO Nairobi,MBA Mombasa',
  'Africa/Dar_es_Salaam': 'DAR Dar es Salaam,ZNZ Zanzibar,JRO Kilimanjaro',
  'Africa/Kigali': 'KGL Kigali',
  'Africa/Kampala': 'EBB Entebbe',
  'Africa/Johannesburg': 'JNB Johannesburg,CPT Cape Town,DUR Durban',
  'Indian/Mauritius': 'MRU Mauritius',
  'Indian/Mahe': 'SEZ Seychelles',
  // ---- Asia
  'Asia/Karachi': 'KHI Karachi,LHE Lahore,ISB Islamabad',
  'Asia/Kolkata': 'DEL Delhi,BOM Mumbai,BLR Bengaluru,MAA Chennai,HYD Hyderabad,CCU Kolkata,COK Kochi,GOI Goa,AMD Ahmedabad,PNQ Pune,TRV Thiruvananthapuram,JAI Jaipur',
  'Asia/Colombo': 'CMB Colombo',
  'Asia/Kathmandu': 'KTM Kathmandu',
  'Asia/Dhaka': 'DAC Dhaka',
  'Indian/Maldives': 'MLE Malé',
  'Asia/Almaty': 'ALA Almaty',
  'Asia/Tashkent': 'TAS Tashkent',
  'Asia/Bangkok': 'BKK Bangkok,DMK Bangkok,HKT Phuket,CNX Chiang Mai,USM Koh Samui',
  'Asia/Ho_Chi_Minh': 'SGN Ho Chi Minh City,HAN Hanoi,DAD Da Nang',
  'Asia/Phnom_Penh': 'PNH Phnom Penh,REP Siem Reap',
  'Asia/Yangon': 'RGN Yangon',
  'Asia/Kuala_Lumpur': 'KUL Kuala Lumpur,PEN Penang,BKI Kota Kinabalu',
  'Asia/Singapore': 'SIN Singapore',
  'Asia/Jakarta': 'CGK Jakarta',
  'Asia/Makassar': 'DPS Bali',
  'Asia/Manila': 'MNL Manila,CEB Cebu',
  'Asia/Shanghai': 'PEK Beijing,PKX Beijing,PVG Shanghai,SHA Shanghai,CAN Guangzhou,SZX Shenzhen,CTU Chengdu,TFU Chengdu,CKG Chongqing,XIY Xi\'an,KMG Kunming,HGH Hangzhou,NKG Nanjing,WUH Wuhan,XMN Xiamen,TAO Qingdao,CSX Changsha',
  'Asia/Hong_Kong': 'HKG Hong Kong',
  'Asia/Macau': 'MFM Macau',
  'Asia/Taipei': 'TPE Taipei,TSA Taipei,KHH Kaohsiung',
  'Asia/Seoul': 'ICN Seoul,GMP Seoul,PUS Busan,CJU Jeju',
  'Asia/Tokyo': 'NRT Tokyo,HND Tokyo,KIX Osaka,ITM Osaka,NGO Nagoya,CTS Sapporo,FUK Fukuoka,OKA Okinawa',
  'Asia/Ulaanbaatar': 'UBN Ulaanbaatar',
  // ---- Oceania
  'Australia/Perth': 'PER Perth',
  'Australia/Darwin': 'DRW Darwin',
  'Australia/Adelaide': 'ADL Adelaide',
  'Australia/Brisbane': 'BNE Brisbane,OOL Gold Coast,CNS Cairns',
  'Australia/Sydney': 'SYD Sydney,CBR Canberra',
  'Australia/Melbourne': 'MEL Melbourne,AVV Melbourne',
  'Australia/Hobart': 'HBA Hobart',
  'Pacific/Auckland': 'AKL Auckland,WLG Wellington,CHC Christchurch,ZQN Queenstown',
  'Pacific/Fiji': 'NAN Nadi',
  'Pacific/Tahiti': 'PPT Papeete',
  'Pacific/Guam': 'GUM Guam',
};

export interface Airport {
  code: string;
  city: string;
  zone: string;
}

export const AIRPORTS: ReadonlyMap<string, Airport> = new Map(
  Object.entries(BY_ZONE).flatMap(([zone, list]) =>
    list.split(',').map((x) => {
      const code = x.slice(0, 3);
      return [code, { code, city: x.slice(4), zone }] as const;
    }),
  ),
);

export const airport = (code: string | undefined): Airport | undefined => (code ? AIRPORTS.get(code.toUpperCase()) : undefined);

// ---- by city name ("Toronto, Canada", "Ciudad de Mexico"), for itineraries that print no codes: the city's first
// (main) airport. Matched without accents or case.
const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
// (and where several cities share a name, the one a traveller means: London is Heathrow, not London, Ontario)
const ALIASES: Record<string, string> = { 'kingston': 'KIN', 'cordoba': 'COR', 'london': 'LHR', 'portland': 'PDX', 'birmingham': 'BHX', 'ciudad de mexico': 'MEX', 'mexico df': 'MEX', 'new york city': 'JFK', 'sao paulo': 'GRU', 'praha': 'PRG', 'wien': 'VIE', 'munchen': 'MUC', 'roma': 'FCO', 'firenze': 'FLR', 'venezia': 'VCE', 'lisboa': 'LIS', 'bruxelles': 'BRU', 'kobenhavn': 'CPH', 'beijing capital': 'PEK' };
const BY_CITY = new Map<string, Airport>();
for (const [k, code] of Object.entries(ALIASES)) { const a = AIRPORTS.get(code); if (a) BY_CITY.set(k, a); }
// ("Ontario" is the province far more often than the airport in California: found by its code only)
const NOT_A_CITY = new Set(['ontario']);
for (const a of AIRPORTS.values()) { const c = fold(a.city.replace(/\s*\(.*\)$/, '')); if (!BY_CITY.has(c) && !NOT_A_CITY.has(c)) BY_CITY.set(c, a); }
const CITY_RE = new RegExp(`(?<![\\p{L}])(?:${[...BY_CITY.keys()].sort((a, b) => b.length - a.length).map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![\\p{L}])`, 'giu');
/** Every city with an airport named in `s`, where it is.  */
export function citiesIn(s: string): { at: number; end: number; airport: Airport }[] {
  // Folded a character at a time, with where each one came from: an accent typed as its own character ("Montréal",
  // as some keyboards and PDFs write it) is dropped from the folded text and not from the positions.
  let f = '';
  const pos: number[] = [];
  for (let i = 0; i < s.length; i++) {
    if (/[\u0300-\u036f]/.test(s[i])) continue;
    f += (fold(s[i]) + ' ')[0];
    pos.push(i);
  }
  const endOf = (k: number) => { let e = pos[k - 1] + 1; while (e < s.length && /[\u0300-\u036f]/.test(s[e])) e++; return e; };
  // (a city is written with a capital: "nice", "split", "cork" in a sentence aren't Nice, Split and Cork)
  return [...f.matchAll(CITY_RE)].filter((m) => /\p{Lu}/u.test(s[pos[m.index!]] ?? '')).map((m) => ({ at: pos[m.index!], end: endOf(m.index! + m[0].length), airport: BY_CITY.get(m[0])! }));
}
// Cities that share a name, each with its zone: for a train or a bus, where "London" next to "Toronto" is the one in
// Ontario and "Kingston" is not Jamaica's (a flight by city name still means the one a traveller flies to: BY_CITY).
const ZONES_BY_CITY = new Map<string, string[]>();
for (const a of AIRPORTS.values()) {
  const c = fold(a.city.replace(/\s*\(.*\)$/, ''));
  if (!ZONES_BY_CITY.get(c)?.includes(a.zone)) ZONES_BY_CITY.set(c, [...(ZONES_BY_CITY.get(c) ?? []), a.zone]);
}
/** The zones the first city named in `s` may be in — the usual meaning first. Empty when no city is known. */
export function zonesOfCity(s: string): string[] {
  const c = citiesIn(s)[0];
  if (!c) return [];
  const key = fold(s.slice(c.at, c.end));
  return [...new Set([c.airport.zone, ...(ZONES_BY_CITY.get(key) ?? [])])];
}
