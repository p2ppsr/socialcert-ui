import { describe, expect, it, vi } from 'vitest'
import { CertificateAttempt, createTerraVisitAuth, families, type Metadata } from '../src/utils/certification'
import { checkTerraCertificate, clearTerraAttempt, readTerraAttempt, writeTerraAttempt } from '../src/utils/terraCertificateRecovery'

const attemptId = '1653af41-9358-427e-80ea-1d7bab7e7f12'
function fixture() {
  const issuer = 'issuer-fixture'
  const subject = 'wallet-fixture'
  const metadata: Metadata = {
    version: 'fixture', issuer: { network: 'ttn', publicKey: issuer,
      checkpoint: { height: 35000, hash: '000000003aa3d93df736467e9db7386d56d0fd85fbe8f54fe087198c3de588d2' } },
    families: [{ ...families.email, fields: ['email'], enabled: true }],
    verification: { maxAgeSeconds: 900 }
  }
  const certificate = { type: families.email.type, subject, certifier: issuer, fields: { email: 'encrypted-fixture' },
    signature: 'signature-fixture', serialNumber: 'original-serial', revocationOutpoint: '0'.repeat(64) + '.0' }
  const deps = {
    metadata: vi.fn(async () => metadata), identity: vi.fn(async () => subject),
    network: vi.fn(async () => 'testnet' as const),
    headerAt: async () => '00000020a453e000e21dd52569609a4cc10d2a4f2a8a2e00b8678b471d17186a00000000586dc28762b76c261e0f8304019f53e4fc4c5ed95d77e13185a86af656b2da055d93c46affff001d00a87231',
    receipt: vi.fn(async () => ({ state: 'issued', certificate, encryptedKeyring: { email: 'keyring-fixture' } })),
    verify: vi.fn(async () => true), stored: vi.fn(async () => true),
    restore: vi.fn(async () => certificate), acquire: vi.fn(async () => certificate),
    publish: vi.fn(async () => ({ status: 'success' }))
  }
  return { certificate, deps, metadata }
}

describe('Terra certificate recovery after reopening', () => {
  it('stores only the opaque attempt and checks one matching saved certificate without a write', async () => {
    const contents = new Map<string, string>()
    const storage = { getItem: (key: string) => contents.get(key) ?? null, setItem: (key: string, value: string) => contents.set(key, value),
      removeItem: (key: string) => contents.delete(key) } as unknown as Storage
    const { deps, certificate, metadata } = fixture()
    writeTerraAttempt(storage, attemptId)
    expect([...contents.values()]).toEqual([attemptId])
    expect(await checkTerraCertificate(readTerraAttempt(storage)!, metadata, { deps })).toEqual({ state: 'saved', certificate })
    expect(deps.restore).not.toHaveBeenCalled()
    expect(deps.acquire).not.toHaveBeenCalled()
    expect(deps.publish).not.toHaveBeenCalled()
    clearTerraAttempt(storage, attemptId)
    expect(readTerraAttempt(storage)).toBeNull()
  })
  it.each([{ permissionDenied: true }, { code: 'ERR_PERMISSION_DENIED' }])(
    'keeps the same request available after a declined connection or inventory check (%j)', async decline => {
      const { deps, metadata, certificate } = fixture()
      deps.identity.mockRejectedValueOnce(Object.assign(new Error('bridge'), decline))
      await expect(checkTerraCertificate(attemptId, metadata, { deps })).rejects.toThrow('Certificate check cancelled')
      expect(deps.receipt).not.toHaveBeenCalled()
      deps.stored.mockRejectedValueOnce(decline)
      await expect(checkTerraCertificate(attemptId, metadata, { deps, restore: true })).rejects.toThrow('Certificate check cancelled')
      expect(await checkTerraCertificate(attemptId, metadata, { deps })).toEqual({ state: 'saved', certificate })
      expect(deps.receipt).toHaveBeenCalledTimes(2)
      expect(deps.receipt).toHaveBeenLastCalledWith(attemptId, metadata, expect.anything())
      expect(deps.acquire).not.toHaveBeenCalled()
      expect(deps.restore).not.toHaveBeenCalled()
      expect(deps.publish).not.toHaveBeenCalled()
    })
  it('checks the same certificate after an interrupted wallet prompt without another issuance or save', async () => {
    const { deps, metadata, certificate } = fixture()
    const interrupted = Object.assign(new Error('bridge'), { code: 1, walletInterrupted: true })
    deps.identity.mockRejectedValueOnce(interrupted)
    await expect(checkTerraCertificate(attemptId, metadata, { deps })).rejects.toThrow('Certificate check interrupted')
    expect(deps.receipt).not.toHaveBeenCalled()
    deps.stored.mockRejectedValueOnce(interrupted)
    await expect(checkTerraCertificate(attemptId, metadata, { deps, restore: true })).rejects.toThrow('Certificate check interrupted')
    expect(deps.restore).not.toHaveBeenCalled()
    expect(await checkTerraCertificate(attemptId, metadata, { deps })).toEqual({ state: 'saved', certificate })
    expect(deps.receipt).toHaveBeenCalledTimes(2)
    expect(deps.receipt).toHaveBeenLastCalledWith(attemptId, metadata, expect.anything())
    expect(deps.acquire).not.toHaveBeenCalled()
    expect(deps.publish).not.toHaveBeenCalled()
  })
  it('does not issue again after a wallet interruption during an original save', async () => {
    const { deps } = fixture()
    const attempt = new CertificateAttempt('email', deps)
    deps.acquire.mockRejectedValueOnce({ code: 1, walletInterrupted: true })
    const save = () => attempt.finish({ email: 'person@example.invalid' }, false, vi.fn(), attemptId)
    await expect(save()).rejects.toThrow('Save interrupted')
    await expect(save()).rejects.toThrow('Issuance could not be confirmed')
    expect(deps.acquire).toHaveBeenCalledOnce()
    expect(deps.publish).not.toHaveBeenCalled()
  })
  it('stops after an interrupted import and lets the user check the result first', async () => {
    const { deps, metadata, certificate } = fixture()
    deps.stored.mockResolvedValueOnce(false)
    deps.restore.mockRejectedValueOnce({ walletInterrupted: true })
    await expect(checkTerraCertificate(attemptId, metadata, { deps, restore: true })).rejects.toThrow('Save interrupted')
    expect(deps.stored).toHaveBeenCalledOnce()
    expect(await checkTerraCertificate(attemptId, metadata, { deps })).toEqual({ state: 'saved', certificate })
    expect(deps.restore).toHaveBeenCalledOnce()
    expect(deps.acquire).not.toHaveBeenCalled()
    expect(deps.publish).not.toHaveBeenCalled()
  })
  it('stops after a declined save without another wallet prompt', async () => {
    const { deps, metadata } = fixture()
    deps.stored.mockResolvedValueOnce(false)
    deps.restore.mockRejectedValueOnce({ permissionDenied: true })
    await expect(checkTerraCertificate(attemptId, metadata, { deps, restore: true })).rejects.toThrow('Save cancelled')
    expect(deps.stored).toHaveBeenCalledOnce()
    expect(deps.acquire).not.toHaveBeenCalled()
  })
  it('keeps wallet outages and service errors distinct from a wallet refusal', async () => {
    const { deps, metadata } = fixture()
    const offline = Object.assign(new Error('offline'), { permissionDenied: 'true', walletInterrupted: 'true', code: 1 })
    deps.identity.mockRejectedValueOnce(offline)
    await expect(checkTerraCertificate(attemptId, metadata, { deps })).rejects.toBe(offline)
    const service = Object.assign(new Error('forbidden'), { code: 'ERR_PERMISSION_DENIED', walletInterrupted: true })
    deps.receipt.mockRejectedValueOnce(service)
    await expect(checkTerraCertificate(attemptId, metadata, { deps })).rejects.toBe(service)
    expect(deps.restore).not.toHaveBeenCalled()
  })
  it('only saves after explicit approval and confirms the same original after a lost import response', async () => {
    const { deps, certificate, metadata } = fixture()
    deps.stored.mockResolvedValueOnce(false)
    expect(await checkTerraCertificate(attemptId, metadata, { deps })).toEqual({ state: 'restore' })
    expect(deps.restore).not.toHaveBeenCalled()
    deps.stored.mockResolvedValueOnce(false)
    deps.restore.mockRejectedValueOnce(new Error('simulated lost import response'))
    expect(await checkTerraCertificate(attemptId, metadata, { restore: true, deps })).toEqual({ state: 'saved', certificate })
    expect(deps.restore).toHaveBeenCalledWith(certificate, { email: 'keyring-fixture' })
    expect(deps.acquire).not.toHaveBeenCalled()
  })
  it('refuses changed wallet and unverifiable receipt before import', async () => {
    const { deps, metadata } = fixture()
    deps.identity.mockResolvedValueOnce('wallet-fixture').mockResolvedValueOnce('different-wallet')
    await expect(checkTerraCertificate(attemptId, metadata, { restore: true, deps })).rejects.toThrow(/original Terra wallet/)
    deps.verify.mockResolvedValueOnce(false)
    await expect(checkTerraCertificate(attemptId, metadata, { restore: true, deps })).rejects.toThrow(/could not be verified/)
    expect(deps.restore).not.toHaveBeenCalled()
  })
})


describe('Terra authentication within a single verification visit', () => {
  const emailUrl = 'https://staging-backend.socialcert.net/handleEmailVerification'
  const receiptUrl = 'https://staging-backend.socialcert.net/terraCertificateReceipt'
  it('reuses the authenticated visit client, then starts a fresh visit after context changes', async () => {
    const { metadata } = fixture()
    let issuer = metadata.issuer.publicKey
    let origin = 'https://staging.socialcert.net'
    const fetch = vi.fn(async () => new Response('{}', { headers: { 'x-bsv-auth-identity-key': issuer } }))
    const createClient = vi.fn(() => ({ fetch }))
    const visit = createTerraVisitAuth({ origin: () => origin, createClient })
    await visit.fetch(metadata, emailUrl, { method: 'POST' })
    await visit.fetch(metadata, emailUrl, { method: 'POST' })
    await visit.fetch(metadata, receiptUrl, { method: 'POST' })
    expect(createClient).toHaveBeenCalledTimes(1)
    expect(fetch).toHaveBeenLastCalledWith(receiptUrl, {
      method: 'POST', allowPayments: false, expectedIdentityKey: issuer, requireMutualAuth: true
    })
    visit.clear()
    await visit.fetch(metadata, receiptUrl, { method: 'POST' })
    expect(createClient).toHaveBeenCalledTimes(2)
    issuer = 'other-test-issuer'
    await visit.fetch({ ...metadata, issuer: { ...metadata.issuer, publicKey: issuer } }, receiptUrl, { method: 'POST' })
    expect(createClient).toHaveBeenCalledTimes(3)
    expect(createClient).toHaveBeenLastCalledWith(issuer)
    origin = 'https://socialcert.net'
    await expect(visit.fetch(metadata, receiptUrl, { method: 'POST' })).rejects.toThrow(/Open the Terra verification service/)
    expect(fetch).toHaveBeenCalledTimes(5)
  })
  it('discards a response after a wallet context event or from a different issuer', async () => {
    const { metadata } = fixture()
    const fetch = vi.fn(async () => new Response('{}', { headers: { 'x-bsv-auth-identity-key': 'wrong-issuer' } }))
    const createClient = vi.fn(() => ({ fetch }))
    const visit = createTerraVisitAuth({ origin: () => 'https://staging.socialcert.net', createClient })
    fetch.mockImplementationOnce(async () => {
      visit.clear()
      return new Response('{}', { headers: { 'x-bsv-auth-identity-key': metadata.issuer.publicKey } })
    })
    await expect(visit.fetch(metadata, emailUrl, { method: 'POST' })).rejects.toThrow(/wallet changed/)
    await expect(visit.fetch(metadata, receiptUrl, { method: 'POST' })).rejects.toThrow(/issuer could not be verified/)
    expect(createClient).toHaveBeenCalledTimes(2)
  })
  it('keeps email verification scoped to the exact service and routes', async () => {
    const { metadata } = fixture()
    const createClient = vi.fn(() => ({ fetch: vi.fn() }))
    const visit = createTerraVisitAuth({ origin: () => 'https://staging.socialcert.net', createClient })
    const options = { method: 'POST' }
    await expect(visit.fetch(metadata, emailUrl, { method: 'GET' })).rejects.toThrow(/Open the Terra verification service/)
    await expect(visit.fetch(metadata, emailUrl + '?unapproved=true', options)).rejects.toThrow(/Open the Terra verification service/)
    await expect(visit.fetch(metadata, 'https://staging-backend.socialcert.net/signCertificate', options)).rejects.toThrow(/Open the Terra verification service/)
    await expect(visit.fetch({ ...metadata, issuer: { ...metadata.issuer, network: 'main' } }, emailUrl, options)).rejects.toThrow(/Open the Terra verification service/)
    expect(createClient).not.toHaveBeenCalled()
  })
})
