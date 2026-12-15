const env = import.meta.env;

// Values inherited from a shell can carry accidental trailing whitespace
// (e.g. cmd.exe `set VAR=value && ...` keeps the space before `&&` in the
// value). That must never silently disable emulator mode, so trim first.
const envValue = (value) => String(value ?? '').trim();

const truthy = (value) => envValue(value).toLowerCase() === 'true';

// Emulators are only allowed in the Vite development server. A production
// build never connects to localhost even if the flag is left enabled.
export const useEmulators = Boolean(env.DEV) && truthy(env.VITE_FIREBASE_USE_EMULATORS);

export const emulatorHost = envValue(env.VITE_FIREBASE_EMULATOR_HOST) || '127.0.0.1';

const emulatorPort = (value, fallback) => {
  const port = Number(envValue(value));
  return Number.isInteger(port) && port > 0 ? port : fallback;
};

export const emulatorPorts = {
  auth: emulatorPort(env.VITE_FIREBASE_AUTH_EMULATOR_PORT, 9099),
  firestore: emulatorPort(env.VITE_FIREBASE_FIRESTORE_EMULATOR_PORT, 8080),
  functions: emulatorPort(env.VITE_FIREBASE_FUNCTIONS_EMULATOR_PORT, 5001),
  storage: emulatorPort(env.VITE_FIREBASE_STORAGE_EMULATOR_PORT, 9199)
};

// The backend emulator project is fixed by the running Emulator Suite.
// Local development sets VITE_FIREBASE_EMULATOR_PROJECT_ID (e.g. demo-iti in
// frontend/.env.local) to match the `--project` the Emulator Suite was
// started with; the previous fixed id remains the default for compatibility.
export const EMULATOR_PROJECT_ID =
  envValue(env.VITE_FIREBASE_EMULATOR_PROJECT_ID) || 'iti-attendance-system-dd901';

const projectId = useEmulators
  ? EMULATOR_PROJECT_ID
  : envValue(env.VITE_FIREBASE_PROJECT_ID);

const apiKey = envValue(env.VITE_FIREBASE_API_KEY) || (useEmulators ? 'demo-api-key' : '');

if (!projectId || !apiKey) {
  throw new Error(
    'Firebase is not configured. Set VITE_FIREBASE_* values in .env.local (see .env.example).'
  );
}

export const firebaseConfig = {
  apiKey,
  authDomain:
    envValue(env.VITE_FIREBASE_AUTH_DOMAIN) ||
    (useEmulators ? `${EMULATOR_PROJECT_ID}.firebaseapp.com` : ''),
  projectId,
  storageBucket:
    envValue(env.VITE_FIREBASE_STORAGE_BUCKET) ||
    (useEmulators ? `${EMULATOR_PROJECT_ID}.appspot.com` : ''),
  messagingSenderId: envValue(env.VITE_FIREBASE_MESSAGING_SENDER_ID) || '000000000000',
  appId: envValue(env.VITE_FIREBASE_APP_ID) || (useEmulators ? '1:000000000000:web:demo' : '')
};

export const FUNCTIONS_REGION = 'us-central1';

// Trusted backend (external Node/Admin service) base URL, e.g.
// https://api.example.com. Empty in emulator development, where retained
// privileged operations use the Functions emulator via httpsCallable.
// In production (Spark) this MUST point at the deployed backend for
// create/update/provisioning operations; listing/reads use Firestore directly.
export const BACKEND_API_URL = envValue(env.VITE_BACKEND_API_URL);
