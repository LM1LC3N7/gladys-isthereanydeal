// -----------------------------------------------------------------------------
// Runtime texts shown in Gladys (connection status, test button) in English
// and French. They name fields, never their values.
// -----------------------------------------------------------------------------

const minutes = (ms) => Math.max(1, Math.ceil(ms / 60_000));
const duration = (ms) => {
  const m = minutes(ms);
  return m < 120 ? `${m} min` : `${Math.ceil(m / 60)} h`;
};

const FIELD_NAMES = {
  api_key: { en: 'API key', fr: "clé d'API" },
  games: { en: 'games', fr: 'jeux' },
  country: { en: 'country', fr: 'pays' },
  refresh_minutes: { en: 'refresh interval', fr: 'intervalle de lecture' },
};

const names = (fields, lang) => fields.map((f) => FIELD_NAMES[f]?.[lang] ?? f).join(', ');

export const T = {
  notConfigured: {
    en: 'Enter the API key of your IsThereAnyDeal app.',
    fr: "Saisissez la clé d'API de votre application IsThereAnyDeal.",
  },
  invalid: (fields) => ({
    en: `Invalid configuration: ${names(fields, 'en')}. Nothing is sent to IsThereAnyDeal until it is fixed.`,
    fr: `Configuration invalide : ${names(fields, 'fr')}. Rien n'est envoyé à IsThereAnyDeal avant correction.`,
  }),
  noGames: {
    en: 'Enter the games to follow (Steam app ids or titles, separated by ";").',
    fr: 'Saisissez les jeux à suivre (identifiants Steam ou titres, séparés par « ; »).',
  },
  ready: {
    en: 'Ready: the first prices are read in a moment.',
    fr: 'Prêt : les premiers prix sont lus dans un instant.',
  },
  ok: ({ followed, notFound, stale = 0 }) => ({
    en: `IsThereAnyDeal answers: ${followed} game(s) followed.${notFound ? ` Not found: ${notFound} (asked again in 24 h).` : ''}${stale ? ` Currency changed for ${stale} device(s): press "Update" in the Discovery tab (prices held until then).` : ''}`,
    fr: `IsThereAnyDeal répond : ${followed} jeu(x) suivi(s).${notFound ? ` Introuvable(s) : ${notFound} (redemandé dans 24 h).` : ''}${stale ? ` Devise changée pour ${stale} appareil(s) : appuyez sur « Mettre à jour » dans l'onglet Découverte (prix retenus jusque-là).` : ''}`,
  }),
  refused: {
    en: 'IsThereAnyDeal refused this API key twice in a row (HTTP 401/403): nothing more is sent with it. Check it on isthereanydeal.com (Apps), then save a new key or press "Test IsThereAnyDeal".',
    fr: "IsThereAnyDeal a refusé cette clé d'API deux fois de suite (HTTP 401/403) : plus rien n'est envoyé avec elle. Vérifiez-la sur isthereanydeal.com (Apps), puis enregistrez une nouvelle clé ou appuyez sur « Tester IsThereAnyDeal ».",
  },
  paused429: (ms) => ({
    en: `IsThereAnyDeal asked to slow down (HTTP 429): next request in ${duration(ms)}.`,
    fr: `IsThereAnyDeal a demandé de ralentir (HTTP 429) : prochaine requête dans ${duration(ms)}.`,
  }),
  pausedError: (reason, ms) => ({
    en: `IsThereAnyDeal did not answer properly (${reason}): next request in ${duration(ms)}.`,
    fr: `IsThereAnyDeal n'a pas répondu correctement (${reason}) : prochaine requête dans ${duration(ms)}.`,
  }),
  budget: (limit, ms) => ({
    en: `Call limit of this integration reached (${limit} calls in one hour): next request in ${duration(ms)}.`,
    fr: `Limite d'appels de cette intégration atteinte (${limit} appels en une heure) : prochaine requête dans ${duration(ms)}.`,
  }),
  stateUnreadable: {
    en: '/data/state.json is unreadable: read again every 10 s, nothing is sent to IsThereAnyDeal meanwhile.',
    fr: "/data/state.json est illisible : relu toutes les 10 s, rien n'est envoyé à IsThereAnyDeal en attendant.",
  },
  notWritable: {
    en: '/data/state.json cannot be written: the calls cannot be counted, nothing is sent to IsThereAnyDeal until a write succeeds.',
    fr: "/data/state.json ne peut pas être écrit : les appels ne peuvent pas être comptés, rien n'est envoyé à IsThereAnyDeal avant qu'une écriture réussisse.",
  },
  reserveUsed: (ms) => ({
    en: `/data/state.json cannot be written: the reserve of 2 calls is used, nothing more is sent until a write succeeds (or for ${duration(ms)}).`,
    fr: `/data/state.json ne peut pas être écrit : la réserve de 2 appels est utilisée, plus rien n'est envoyé avant qu'une écriture réussisse (ou pendant ${duration(ms)}).`,
  }),
  configUnread: (ms) => ({
    en: `The configuration could not be read from Gladys: new try in ${Math.ceil(ms / 1000)} s.`,
    fr: `La configuration n'a pas pu être lue depuis Gladys : nouvel essai dans ${Math.ceil(ms / 1000)} s.`,
  }),
  stopped: {
    en: 'The integration is stopping: nothing sent.',
    fr: "L'intégration s'arrête : rien envoyé.",
  },
  noTime: {
    en: 'Not enough time left before the button gives up: nothing sent.',
    fr: "Plus assez de temps avant que le bouton n'abandonne : rien envoyé.",
  },
  unreadable: (reason) => ({
    en: `IsThereAnyDeal answered, but the answer is unreadable (${reason}).`,
    fr: `IsThereAnyDeal a répondu, mais la réponse est illisible (${reason}).`,
  }),
  testWait: (ms) => ({
    en: `A test ran less than 30 s ago: try again in ${Math.ceil(ms / 1000)} s.`,
    fr: `Un test a eu lieu il y a moins de 30 s : réessayez dans ${Math.ceil(ms / 1000)} s.`,
  }),
  testOk: ({ calls, limit }) => ({
    en: `IsThereAnyDeal accepted the API key. Calls in the last hour: ${calls} of ${limit}.`,
    fr: `IsThereAnyDeal a accepté la clé d'API. Appels sur la dernière heure : ${calls} sur ${limit}.`,
  }),
};

/** The English text of a message, for the errors that Gladys logs. */
export const en = (message) => message.en;

/** Device and feature names (English: Gladys shows them as given). */
export const FEATURE_NAMES = {
  'best-price': 'Best price',
  'regular-price': 'Regular price',
  'history-low': 'All-time low',
  'best-deal': 'Best deal',
};
