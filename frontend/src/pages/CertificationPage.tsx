import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import Page from '../components/Page'
import { CertificateAttempt, createTerraVisitAuth, FlowError, isWalletDecline, isWalletInterruption, families, Family, loadMetadata, Metadata, networkName, request, requireFamily, requireWalletNetwork, safeError, Stage, wallet } from '../utils/certification'
import { checkTerraCertificate, clearTerraAttempt, readTerraAttempt, writeTerraAttempt } from '../utils/terraCertificateRecovery'
const paths = {email:'/EmailVerification',x:'/XVerification',discord:'/DiscordVerification'}
const consentKey = (family: Family) => `socialcert-consent-${family}`
export default function CertificationPage({family}: {family: Family}) {
  const [metadata,setMetadata] = useState<Metadata>()
  const [error,setError] = useState('')
  const [stage,setStage] = useState<Stage>('idle')
  const [busy,setBusy] = useState(false)
  const [email,setEmail] = useState('')
  const [sentEmail,setSentEmail] = useState('')
  const [code,setCode] = useState('')
  const [consent,setConsent] = useState(false)
  const [fields,setFields] = useState<Record<string,string>>()
  const [sentAt,setSentAt] = useState(0)
  const [terraAttempt,setTerraAttempt] = useState(() => {
    try { return family === 'email' ? readTerraAttempt(localStorage) : null } catch { return null }
  })
  const [recovery,setRecovery] = useState<'check' | 'reverify' | 'verified' | 'restore'>('check')
  const [now,setNow] = useState(Date.now())
  const attempt = useRef(new CertificateAttempt(family))
  const terraVisitAuth = useRef(createTerraVisitAuth())
  const pending = useRef(false)
  const callbackStarted = useRef(false)
  const [callback] = useState(() => Object.fromEntries(new URLSearchParams(window.location.search)))
  const title = families[family].name
  const terra = window.location.hostname === 'staging.socialcert.net' || metadata?.issuer.network === 'ttn'
  const checkService = async () => {setError('');try {const data=await loadMetadata();requireFamily(data,family);setMetadata(data)}catch(e){terraVisitAuth.current.clear();setMetadata(undefined);setError(safeError(e))}}
  const run = async (operation: () => Promise<void>) => {
    if(pending.current) return
    pending.current=true;setBusy(true);setError('')
    try {await operation()}catch(e){setError(safeError(e));if(!attempt.current.checked)setStage('error')}
    finally {pending.current=false;setBusy(false)}
  }
  const finish = async (values: Record<string,string>, reveal: boolean, attemptId?: string) => {setFields(values);await attempt.current.finish(values,reveal,setStage,attemptId)}
  useEffect(()=>{void checkService();const timer=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(timer)},[family])
  useEffect(() => {
    const clear = terraVisitAuth.current.clear
    window.addEventListener('pagehide', clear)
    document.addEventListener('walletstatechange', clear)
    return () => {
      clear()
      window.removeEventListener('pagehide', clear)
      document.removeEventListener('walletstatechange', clear)
    }
  }, [family])
  useEffect(()=>{
    if(family==='email' || callbackStarted.current) return
    callbackStarted.current=true
    if(!Object.keys(callback).length)return
    // Keep provider material in this attempt's memory only; never in browser history/storage.
    window.history.replaceState(null,'',paths[family])
    if(callback.error || callback.denied || !(family==='x' ? callback.oauth_token && callback.oauth_verifier : callback.code)) {setError('Provider sign-in was cancelled or incomplete. Sign in again when you are ready.');setStage('error');sessionStorage.removeItem(consentKey(family));return}
    void run(async()=>{
      setStage('verifying')
      const raw=sessionStorage.getItem(consentKey(family));sessionStorage.removeItem(consentKey(family))
      let saved: {subject:string;reveal:boolean;created:number;state?:string;requestToken?:string}|undefined
      try {saved=raw?JSON.parse(raw):undefined}catch{/* malformed consent is not authorization */}
      if(window.location.hostname==='www.socialcert.net'){window.location.replace('https://socialcert.net'+paths[family]);return}
    const subject=(await wallet.getPublicKey({identityKey:true})).publicKey
      if(!saved || typeof saved.subject!=='string' || typeof saved.reveal!=='boolean' || typeof saved.created!=='number' || !Number.isFinite(saved.created) || saved.subject!==subject || Date.now()-saved.created>900000 || Date.now()<saved.created) throw new FlowError('The sign-in attempt expired or your wallet changed. Start sign-in again; no certificate has been requested.')
      if(family==='discord' ? !saved.state || callback.state!==saved.state : !saved.requestToken || callback.oauth_token!==saved.requestToken)throw new FlowError('This provider callback does not match the sign-in attempt. Start sign-in again.')
      setConsent(saved.reveal===true)
      const result=await request(family,family==='x'?{oauthToken:callback.oauth_token,oauthVerifier:callback.oauth_verifier,funcAction:'getUserInfo'}:{accessCode:callback.code,funcAction:'getDiscordData'})
      if(typeof result.userName!=='string' || !result.userName || typeof result.profilePhoto!=='string' || !result.profilePhoto)throw new FlowError('The provider did not return the expected account information. Start sign-in again.')
      await finish({userName:result.userName,profilePhoto:result.profilePhoto},saved.reveal===true)
    })
  },[family,callback])
  const send = () => run(async()=>{
    if(!metadata)throw new FlowError('Retry the service check before sending a code.')
    if (terra) {
      await requireWalletNetwork(metadata)
      // The wallet can offer a visit for an identity request before AuthFetch
      // sends the peer challenge. Both still use the active wallet.
      try {
        await wallet.getPublicKey({ identityKey: true })
      } catch (error) {
        // Some bridges preserve the refusal code. Others report only that
        // the identity call failed. Neither case has contacted the issuer.
        if (isWalletInterruption(error)) {
          throw new FlowError('Connection interrupted. No code was sent. You can try again when you’re ready.')
        }
        if (isWalletDecline(error)) {
          throw new FlowError('Wallet access declined. No code was sent. You can try again when you’re ready.')
        }
        throw new FlowError('No code was sent. To continue, open your wallet and allow SocialCert to connect.')
      }
    }
    const address = terra ? email.trim().toLowerCase() : email.trim()
    const result=await request('email',{email:address,funcAction:'sendEmail'}, terra ? { metadata, auth: terraVisitAuth.current } : undefined)
    if(result.emailSentStatus!==true || typeof result.sentEmail!=='string' || !result.sentEmail)throw new FlowError('The service did not confirm delivery. Check the address and try again.')
    setSentEmail(result.sentEmail);setEmail(result.sentEmail);setSentAt(Date.now());setCode('');setStage('idle')
  })
  const verify = () => run(async()=>{
    if (terra) {
      if (!metadata) throw new FlowError('Retry the service check before verifying the code.')
      await requireWalletNetwork(metadata)
    }
    let attemptId: string | undefined
    if (terra) {
      const current = readTerraAttempt(localStorage)
      if (current && (current !== terraAttempt || recovery !== 'reverify')) {
        throw new FlowError('Check the existing certificate request before verifying again.')
      }
      attemptId = current ?? crypto.randomUUID()
      writeTerraAttempt(localStorage, attemptId)
      setTerraAttempt(attemptId)
    }
    setStage('verifying')
    const result=await request('email',{verifyEmail:sentEmail,verificationCode:code,funcAction:'verifyCode',...(attemptId ? { attemptId } : {})},
      terra && metadata ? { metadata, auth: terraVisitAuth.current } : undefined)
    if (result.verificationStatus !== true) {
      if (attemptId && recovery !== 'reverify') { clearTerraAttempt(localStorage, attemptId); setTerraAttempt(null) }
      setStage('idle')
      throw new FlowError('That code was not accepted. Check the code or request a new one; the service controls expiry and attempt limits.')
    }
    if (attemptId && result.attemptId !== attemptId) throw new FlowError('The issuer did not confirm this request. Check the original certificate before continuing.')
    setRecovery('check')
    if (attemptId) attempt.current = new CertificateAttempt(family)
    await finish({email:sentEmail},consent,attemptId)
  })
  const checkCertificate = (restore = false) => run(async () => {
    if (!terraAttempt || !metadata) throw new FlowError('Retry the service check before checking the certificate.')
    const result = await checkTerraCertificate(terraAttempt, metadata, { restore, auth: terraVisitAuth.current })
    if (result.state === 'saved') {
      attempt.current.certificate = result.certificate
      attempt.current.checked = true
      setStage('complete')
    } else if (result.state === 'verified' || result.state === 'restore') {
      setRecovery(result.state)
      setStage('idle')
    } else {
      setRecovery('reverify')
      setStage('idle')
    }
  })
  const finishVerifiedCertificate = () => run(async () => {
    if (!terraAttempt || !metadata) throw new FlowError('Retry the service check before saving.')
    const result = await checkTerraCertificate(terraAttempt, metadata, { auth: terraVisitAuth.current })
    if (result.state !== 'verified') {
      setRecovery(result.state === 'restore' ? 'restore' : 'check')
      throw new FlowError('This request changed. Check the original certificate before continuing.')
    }
    attempt.current = new CertificateAttempt(family)
    setRecovery('check')
    await finish({ email: email.trim().toLowerCase() }, false, terraAttempt)
  })
  const signIn = () => run(async()=>{
    if(!metadata)throw new FlowError('Retry the service check before signing in.')
    if(window.location.hostname==='www.socialcert.net'){window.location.replace('https://socialcert.net'+paths[family]);return}
    const subject=(await wallet.getPublicKey({identityKey:true})).publicKey
    const state=crypto.randomUUID()
    const authorization={subject,reveal:consent,created:Date.now(),state,requestToken:''}
    if(family==='x'){
      const result=await request('x',{funcAction:'makeRequest',hostURL:window.location.hostname})
      if(typeof result.requestToken!=='string' || !result.requestToken)throw new FlowError('The provider could not start sign-in. Please try again later.')
      authorization.requestToken=result.requestToken
      sessionStorage.setItem(consentKey(family),JSON.stringify(authorization))
      window.location.assign(`https://api.twitter.com/oauth/authenticate?oauth_token=${encodeURIComponent(result.requestToken)}`)
    }else{
      const origin=window.location.hostname==='www.socialcert.net'?'https://socialcert.net':window.location.origin
      const params=new URLSearchParams({client_id:'1202716017055375421',response_type:'code',redirect_uri:origin+'/discordVerification',scope:'identify',state})
      sessionStorage.setItem(consentKey(family),JSON.stringify(authorization))
      window.location.assign('https://discord.com/oauth2/authorize?'+params)
    }
  })
  const c=attempt.current
  const retryReceipt = c.certificate && !c.checked
  const pendingTerra = terra && !!terraAttempt
  const resetTerra = () => {
    if (!terraAttempt || !c.checked) return
    clearTerraAttempt(localStorage, terraAttempt)
    terraVisitAuth.current.clear()
    setTerraAttempt(null)
    attempt.current = new CertificateAttempt(family)
    setSentEmail('')
    setCode('')
    setError('')
    setStage('idle')
    setRecovery('check')
  }
  const cooldown=Math.max(0,(terra?60:30)-Math.floor((now-sentAt)/1000))
  const status = busy
    ? stage === 'issuing' ? 'Approve saving the certificate in your wallet.'
      : stage === 'publishing' ? 'Approve public sharing in your wallet.'
        : 'Check your wallet for an approval request.'
    : stage === 'complete' ? 'Certificate issuance confirmed.'
      : stage === 'partial' ? 'Certificate saved. Public sharing is unconfirmed.' : ''
  return <Page><section className="flow-card">
    <h1>{family === 'email' ? 'Verify your email' : `Verify your ${title} account`}</h1>
    {terra && family === 'email'
      ? !pendingTerra && !sentEmail && <p>Use your assigned QA inbox and a Terra Testnet wallet. Connect for free, then approve saving your private certificate.</p>
      : <p>{family === 'email' ? 'Enter your email to get a verification code.' : 'Sign in with your provider to confirm account control.'} Your certificate is saved in your wallet.</p>}
    <p className="status" data-testid="flow-status" data-stage={stage} role="status">{status}</p>
    {error && <p className="error" role="alert">{error}</p>}
    {!metadata && <button onClick={checkService} disabled={busy}>Retry service check</button>}
  {!terra && !c.attempted && !busy && <label className="consent"><input type="checkbox" data-testid="publication-consent" checked={consent} onChange={e=>setConsent(e.target.checked)}/><span>Also publish my {family==='email'?'email address':'username and profile photo'} for public identity discovery. These attributes will be linked to my wallet identity. Public copies can persist; removal is not guaranteed. Publication may require transaction fees. <Link to="/help">Learn more</Link></span></label>}
  {((!pendingTerra && !c.attempted) || recovery === 'reverify') && family==='email' && <>{!sentEmail?<form onSubmit={e=>{e.preventDefault();void send()}}><label className="form-group">Email address<input type="email" data-testid="email-address" value={email} onChange={e=>setEmail(e.target.value)} autoComplete="email" inputMode="email" required disabled={busy}/></label><button data-testid="send-code" disabled={busy||!metadata}>Send code</button></form>:<><form onSubmit={e=>{e.preventDefault();void verify()}}><p>Enter the six-digit code sent to {sentEmail}.</p><label className="form-group">Verification code<input data-testid="verification-code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={code} onChange={e=>setCode(e.target.value.replace(/[^0-9]/g,''))} required disabled={busy}/></label><button data-testid="verify-code" disabled={busy||code.length!==6}>Verify code</button></form><div className="actions"><button data-testid="resend-code" disabled={busy||cooldown>0} onClick={()=>void send()}>{cooldown>0?`Resend in ${cooldown}s`:'Resend code'}</button><button data-testid="change-address" disabled={busy} onClick={()=>{setSentEmail('');setCode('');setError('');setStage('idle')}}>Change email address</button></div><p>{terra ? 'Use the code from your assigned QA inbox. Ask the test operator if you need help viewing it.' : 'Check your spam folder if the email has not arrived. The service may apply additional sending limits.'}</p></>}</>}
  {!c.attempted && family!=='email' && <button data-testid="oauth-start" disabled={busy||!metadata} onClick={()=>void signIn()}>Sign in with {title}</button>}
  {c.checked&&<div className="receipt" data-testid="certificate-receipt"><h2>Certificate saved in your wallet</h2><p>The issuer signature and wallet inventory were checked. Use your wallet in a compatible app to share certificate attributes when you choose.</p><p data-testid="publication-status">{c.published?'The publication service accepted your public attributes. Discovery in other apps still needs an independent lookup.':c.publicationAttempted?'Publication is unconfirmed. Public copies may already exist; stopping retries does not remove them.':'This attempt has not requested public publication. Your certificate remains in your wallet.'}</p></div>}
  {!pendingTerra&&(stage==='partial'||retryReceipt)&&fields&&<div className="actions"><button data-testid={c.checked?'retry-publication':'retry-issuance'} disabled={busy} onClick={()=>void run(()=>finish(fields,consent))}>{c.checked?'Retry publication':'Check saved wallet receipt'}</button>{c.checked&&<button disabled={busy} onClick={()=>{setConsent(false);void run(()=>finish(fields,false))}}>Stop retrying publication</button>}</div>}
  {!pendingTerra&&c.attempted&&!c.certificate&&<p>Issuance outcome is unknown. Check your wallet before starting again. This attempt will not automatically request a second certificate.</p>}
  {pendingTerra && !c.checked && <section aria-label="Original certificate request">
    {recovery === 'check' && <p>Check whether your original request saved the certificate.</p>}
    {recovery === 'reverify' && <p>The issuer could not confirm verification. Use the original Terra wallet and request a new code for this same request.</p>}
    {recovery === 'verified' && <form onSubmit={e => { e.preventDefault(); void finishVerifiedCertificate() }}>
      <p>The code was verified. Enter the same QA inbox to finish saving the certificate.</p>
      <label className="form-group">QA email address<input type="email" value={email} onChange={e => setEmail(e.target.value)} autoComplete="email" required disabled={busy}/></label>
      <button disabled={busy || !metadata}>Save certificate</button>
    </form>}
    {recovery === 'restore' && <p>The issuer confirmed the original certificate. Save it to this wallet to finish.</p>}
    <div className="actions">
      {recovery === 'restore' && <button data-testid="restore-terra-certificate" disabled={busy || !metadata} onClick={() => void checkCertificate(true)}>Save original certificate</button>}
      <button data-testid="check-terra-certificate" disabled={busy || !metadata} onClick={() => void checkCertificate()}>Check certificate status</button>
    </div>
  </section>}
  {pendingTerra && c.checked && <button disabled={busy} onClick={resetTerra}>Start another verification</button>}
  {metadata && <details>
    <summary>Service and verification details</summary>
    <p>Network: {networkName[metadata.issuer.network]}</p>
    <p>After you verify, you have {Math.ceil(metadata.verification.maxAgeSeconds / 60)} minutes to save the certificate with the same wallet and account. If the window closes, verify again.</p>
  </details>}
  <div className="actions"><Link to="/" data-testid="start-over">Return to methods</Link><Link to="/help">Privacy and help</Link></div></section></Page>
}
