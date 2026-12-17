/**
 * Probe entry — re-exports the app's REAL provider module so the e2e probe
 * exercises shipped logic rather than a hand-written copy.
 */
export { listProviders, writeBinding, bindingPath, readCredentialRefs, credentialPresent } from '../src/main/providers.ts'
