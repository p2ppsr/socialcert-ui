import type { AcquireCertificateResult } from '@bsv/sdk'
import { type Metadata, type TerraVisitAuth, createTerraVisitAuth, families, FlowError, interruptedSave, isWalletDecline, isWalletInterruption, liveDeps, requireFamily, requireWalletNetwork, sameFields, wallet } from './certification'
import { getBaseUrl } from './getBackendUrl'

const attemptKey = 'socialcert-terra-email-attempt'
const sessionChanged = 'Open the original Terra wallet to check this certificate.'

export function readTerraAttempt(storage: Storage): string | null {
  return storage.getItem(attemptKey)
}

export function writeTerraAttempt(storage: Storage, attemptId: string): void {
  try { storage.setItem(attemptKey, attemptId) }
  catch { throw new FlowError('This device cannot remember your certificate request. Enable site storage before verifying the code.') }
}

export function clearTerraAttempt(storage: Storage, attemptId: string): void {
  if (readTerraAttempt(storage) === attemptId) storage.removeItem(attemptKey)
}

type RecoveryResult =
  | { state: 'verified' | 'unavailable' | 'restore' }
  | { state: 'saved'; certificate: AcquireCertificateResult }

const recoveryDeps = {
  ...liveDeps,
  receipt: async (attemptId: string, metadata: Metadata, auth: TerraVisitAuth) => {
    const response = await auth.fetch(metadata, getBaseUrl() + '/terraCertificateReceipt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ attemptId })
    })
    if (!response.ok) {
      throw new FlowError('The issuer could not confirm this request. Check again when your wallet is connected.')
    }
    return await response.json()
  },
  restore: (certificate: AcquireCertificateResult, encryptedKeyring: Record<string, string>) => wallet.acquireCertificate({
    acquisitionProtocol: 'direct',
    certifier: certificate.certifier,
    type: certificate.type,
    serialNumber: certificate.serialNumber,
    fields: certificate.fields,
    signature: certificate.signature,
    revocationOutpoint: certificate.revocationOutpoint,
    keyringRevealer: 'certifier',
    keyringForSubject: encryptedKeyring
  })
}

// Only a typed refusal from a direct wallet call means cancellation.
// Issuer errors (including a 403) must retain their own recovery path.
async function walletCheck<T>(result: Promise<T>): Promise<T> {
  try { return await result } catch (error) {
    if (isWalletInterruption(error)) throw new FlowError('Certificate check interrupted. Your request is still here.')
    if (isWalletDecline(error)) throw new FlowError('Certificate check cancelled. You can check again at any time.')
    throw error
  }
}

export async function checkTerraCertificate(attemptId: string, metadata: Metadata,
  { restore = false, auth = createTerraVisitAuth(), deps = recoveryDeps }:
    { restore?: boolean; auth?: TerraVisitAuth; deps?: typeof recoveryDeps } = {}): Promise<RecoveryResult> {
  const current = await deps.metadata()
  requireFamily(current, 'email')
  if (current.issuer.network !== 'ttn' || current.issuer.publicKey !== metadata.issuer.publicKey) {
    throw new FlowError('The issuer changed. Reopen the original Terra service before continuing.')
  }
  await walletCheck(requireWalletNetwork(current, deps))
  const subject = await walletCheck(deps.identity())
  const receipt = await deps.receipt(attemptId, current, auth)
  if (await walletCheck(deps.identity()) !== subject) throw new FlowError(sessionChanged)
  if (receipt.state === 'verified' || receipt.state === 'unavailable') return { state: receipt.state }
  const certificate = receipt.certificate as AcquireCertificateResult | undefined
  if (receipt.state !== 'issued' || !certificate || certificate.certifier !== current.issuer.publicKey ||
      certificate.subject !== subject || certificate.type !== families.email.type || !certificate.signature ||
      !certificate.fields || !sameFields(Object.keys(certificate.fields), [...families.email.fields]) ||
      !receipt.encryptedKeyring || !sameFields(Object.keys(receipt.encryptedKeyring), [...families.email.fields]) ||
      typeof receipt.encryptedKeyring.email !== 'string' || !receipt.encryptedKeyring.email ||
      !await deps.verify(certificate)) {
    throw new FlowError('The original certificate could not be verified. Check again before saving anything.')
  }
  let stored = await walletCheck(deps.stored(certificate))
  if (!stored && restore) {
    await walletCheck(requireWalletNetwork(current, deps))
    if (await walletCheck(deps.identity()) !== subject) throw new FlowError(sessionChanged)
    // A lost import response or duplicate storage result can both leave the
    // original certificate saved. Check its exact serial and signature again.
    try { await deps.restore(certificate, receipt.encryptedKeyring) } catch (error) {
      if (isWalletInterruption(error)) throw new FlowError(interruptedSave)
      if (isWalletDecline(error)) throw new FlowError('Save cancelled. Your original request is still here.')
    }
    stored = await walletCheck(deps.stored(certificate))
    if (!stored) throw new FlowError('The wallet has not confirmed the save. Check this certificate again.')
  }
  if (await walletCheck(deps.identity()) !== subject) throw new FlowError(sessionChanged)
  return stored ? { state: 'saved', certificate } : { state: 'restore' }
}
