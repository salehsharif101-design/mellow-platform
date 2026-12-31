// Reads the country and city out of a typed location, for "Mellow picks"
// ranking only. Nothing here is ever written back to a profile or a role.

// Country -> city -> the ways it's typed (areas, typos and Arabic included).
const CITIES = {
  'United Arab Emirates': {
    Dubai: ['dubai', 'dubia', 'deira', 'deria', 'al karama', 'al jaddaf', 'al nahda', 'al qusais', 'al qiyadah', 'burjman', 'business bay', 'jabel ali', 'jebel ali', 'ras al khor'],
    'Abu Dhabi': ['abu dhabi', 'abudhabi', 'abudabi', 'au dhabi', 'abu dahbi', 'abu dhabhi', 'abu dnhabi', 'abhudhabi', 'sbu dhbsi', 'musaffah', 'baniyas'],
    Sharjah: ['sharjah', 'sharah'],
    Ajman: ['ajman'],
    'Al Ain': ['al ain', 'alain', 'ala ain'],
    'Ras Al Khaimah': ['ras al khaimah'],
    Fujairah: ['fujairah'],
  },
  Bahrain: {
    Manama: ['manama', 'seef', 'adliya', 'mahooz', 'sanabis', 'hora', 'hoora'],
    Muharraq: ['muharraq', 'busaiteen', 'al hidd'],
    Riffa: ['riffa'],
    'Hamad Town': ['hamad town'],
    Tubli: ['tubli'],
    Sanad: ['sanad'],
    Salmabad: ['salmabad'],
    Janabiya: ['janabiya', 'janabiyah'],
    Karbabad: ['karbabad'],
    Sadad: ['sadad'],
    'Salman City': ['salman city'],
    Budaiya: ['البديع'],
  },
  Egypt: {
    Cairo: ['cairo', 'القاهرة'],
    Giza: ['giza', '6th october', 'الوراق'],
    Alexandria: ['alexandria', 'alexanderia', 'alexander'],
    Assiut: ['assiut', 'assuit'],
    Aswan: ['aswan'],
    Damietta: ['damietta'],
    Ismailia: ['ismailia'],
    Sohag: ['sohag'],
    Tanta: ['tanta'],
    Talkha: ['talkha'],
    Mahalla: ['elmahalla'],
    'Sharm El-Sheikh': ['sharm el sheikh'],
    'Shebin El Qanater': ['shebin'],
    Qanater: ['القناطر'],
    Qena: ['قنا'],
    'Kafr El Sheikh': ['كفر الشيخ'],
    'North Sinai': ['north sina'],
  },
  India: {
    Mumbai: ['mumbai', 'nallasopara'],
    Bengaluru: ['bangalore', 'bengaluru'],
    Delhi: ['delhi'],
    Hyderabad: ['hyderabad'],
    Kochi: ['kochi'],
    Kozhikode: ['kozhikode'],
    Chennai: ['chennai'],
    Trivandrum: ['trivandrum'],
    Lucknow: ['lucknow'],
    Jaipur: ['jaipur'],
    Pune: ['pune'],
    Srinagar: ['srinagar'],
    Kannur: ['kannur'],
    Malappuram: ['malappuram'],
    Thrissur: ['thrissur'],
    Kottayam: ['kottayam'],
    Ananthapuram: ['ananthapuram'],
    Bettiah: ['bettiah'],
    Byndoor: ['byndoor'],
    Darbhanga: ['darbhanga'],
    Dumri: ['dumri'],
    Kotdwara: ['kotdwara'],
    Mayiladuthurai: ['mayiladuthurai'],
    Nagercoil: ['nagercoil'],
    Pondicherry: ['pondicherry'],
    Shivamogga: ['shivamogga'],
    Thuravoor: ['thuravoor'],
  },
  Pakistan: {
    Karachi: ['karachi'],
    Lahore: ['lahore'],
    Islamabad: ['islamabad'],
    Rawalpindi: ['rawalpindi'],
    Multan: ['multan'],
    Haroonabad: ['haroonabad'],
    Kasur: ['kasur'],
    'Pindi Gheb': ['pindi gheb'],
    'Rahim Yar Khan': ['rahim yar khan'],
    Swabi: ['swabi'],
  },
  'Saudi Arabia': { Riyadh: ['riyadh'], Dammam: ['dammam'] },
  Morocco: { Agadir: ['agadir'], 'El Jadida': ['eljadida'], Khemisset: ['khemisset'], Tangier: ['tangier'] },
  Turkey: { Istanbul: ['istanbul'], Izmir: ['izmir'] },
  Qatar: { Doha: ['doha'] },
  Oman: { Muscat: ['muscat'] },
  Jordan: { Amman: ['amman'] },
  Kuwait: {},
  Yemen: { "Sana'a": ['sana a', 'sanaa'] },
  Syria: { Damascus: ['damascus'] },
  Tunisia: { Tunis: ['tunis'] },
  Iran: { Tehran: ['tehran'] },
  Armenia: { Yerevan: ['yerevan'] },
  Indonesia: { Jakarta: ['jakarta'], Kediri: ['kediri'] },
  China: { Beijing: ['beijing'] },
  Azerbaijan: { Baku: ['baku'] },
  'Sri Lanka': { Colombo: ['colombo'] },
  Lithuania: { Vilnius: ['vilnius'] },
  'Bosnia and Herzegovina': { Sarajevo: ['sarajevo'] },
  Italy: { Milan: ['milan'] },
  'United Kingdom': { Birmingham: ['birmingham'], Edinburgh: ['edinburgh'], Leeds: ['leeds'] },
  Canada: { Oakville: ['oakville'] },
  Australia: {},
  Nigeria: { Festac: ['festac'] },
}

// Ways a country is typed besides its own name.
const COUNTRY_ALIASES = {
  'United Arab Emirates': ['uae', 'emirates', 'are', 'uau'],
  Bahrain: ['البحرين'],
  Egypt: ['egy', 'egpyt', 'egypy', 'مصر'],
  India: ['kerala'],
  Indonesia: ['idn'],
  'Saudi Arabia': ['saudi', 'ksa'],
  'United Kingdom': ['uk'],
  Canada: ['ontario'],
  'Bosnia and Herzegovina': ['bih'],
}

// Lower case, no accents or punctuation, padded so only whole words match.
function normalise(value) {
  const words = String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
  return ` ${words} `
}

// { city, country }, either of which can be null. When two cities are typed,
// the first one counts.
export function parseLocation(value) {
  const text = normalise(value)
  let city = null
  let country = null
  let cityAt = Infinity

  for (const [countryName, cities] of Object.entries(CITIES)) {
    for (const [cityName, spellings] of Object.entries(cities)) {
      for (const spelling of spellings) {
        const at = text.indexOf(normalise(spelling))
        if (at !== -1 && at < cityAt) {
          city = cityName
          country = countryName
          cityAt = at
        }
      }
    }
  }

  if (!country) {
    country =
      Object.keys(CITIES).find((name) => [name, ...(COUNTRY_ALIASES[name] || [])].some((alias) => text.includes(normalise(alias)))) ||
      null
  }

  return { city, country }
}

// Remote if the work style says so, or it's blank and the location does.
export function isRemoteRole(role) {
  return /remote/i.test(role.work_style || role.location || '')
}

// 2 for the role's city, 1 for its country, 0 otherwise. Remote roles ignore
// location altogether.
export function locationBoost(candidateLocation, role) {
  if (isRemoteRole(role)) return 0
  const wanted = parseLocation(role.location)
  const theirs = parseLocation(candidateLocation)
  if (wanted.city && wanted.city === theirs.city) return 2
  if (wanted.country && wanted.country === theirs.country) return 1
  return 0
}
