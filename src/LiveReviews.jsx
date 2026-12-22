import React,{useState} from 'react';
import {ArrowUpRight,Gavel,RefreshCcw,Flag,UserPlus,Wallet,ExternalLink, Bot, Copy, ShieldCheck} from 'lucide-react';
import {Button} from './main.jsx';
import {Panel,Empty,Modal} from './Dashboard.jsx';
import {reviews,team,errorMessage} from './api.js';
import {useConfig,useLoader,date,SignInPrompt,ErrorNotice,Timeline,StatusPill,CopyButton,AddressLink} from './LiveShared.jsx';
import {TeamDisputes} from './LiveJobs.jsx';
import {REVIEW_STATUS} from './live.js';

const subjectLabel={job:'Job dispute',assignment:'Quick-task rejection',milestone:'Milestone dispute'};

function CaseTable({items,onOpen}){return <div className="work-table"><div className="work-row work-table-head"><span>Case</span><span>Opened</span><span>Status</span><span>Next step</span></div>{items.map(c=><div className="work-row" key={c.id}><div><b>{subjectLabel[c.subjectKind]}</b><span>{c.openedByClient?'Raised by the client':'Raised by the worker'}{c.dueAt?` · decision due ${date(c.dueAt)}`:''}{c.draws?` · draw ${c.draws}`:''}</span></div><span>{date(c.createdAt)}</span><StatusPill map={REVIEW_STATUS} value={c.status}/><button className="text-link" onClick={()=>onOpen(c.id)}>Review<ArrowUpRight size={15}/></button></div>)}</div>}

export function ReviewerQueue({live,notify}){
 const{session}=live;const[selected,setSelected]=useState(null);
 const queue=useLoader(()=>session?reviews.me(session.token):Promise.resolve(null),[session]);
 if(!session)return <Panel title="Reviews"><SignInPrompt live={live} text="Sign in with your reviewer wallet."/></Panel>;
 return <><Panel title="Cases assigned to you" subtitle={queue.data?`You have resolved ${queue.data.resolvedCount} case${queue.data.resolvedCount===1?'':'s'}. Cases are drawn at random after a delay, and you are never drawn for your own work.`:''} action={<button className="text-link" onClick={queue.reload}><RefreshCcw size={14}/>Refresh</button>}>
  {queue.error?<ErrorNotice message={queue.error} onRetry={queue.reload}/>:!queue.data?<p className="live-loading">Loading…</p>:!queue.data.isReviewer?<Empty title="Not a reviewer" text="The GigWork team adds independent reviewers. Ask them if you’d like to review disputes."/>:queue.data.assigned.length?<CaseTable items={queue.data.assigned} onOpen={setSelected}/>:<Empty title="No cases right now" text="New cases appear here when you are drawn. Each has a 72-hour deadline."/>}
 </Panel>{selected&&<CaseModal id={selected} load={()=>reviews.get(session.token,selected)} resolve={body=>reviews.resolve(session.token,selected,body)} notify={notify} onClose={()=>setSelected(null)} onResolved={()=>{setSelected(null);queue.reload()}}/>}</>;
}

export function TeamConsole({live,notify}){
 const{session}=live;const[tab,setTab]=useState('cases');
 if(!session)return <Panel title="Team"><SignInPrompt live={live} text="Sign in with a GigWork team wallet."/></Panel>;
 if(!live.isTeam)return <Panel title="Team"><Empty title="Team wallets only" text="This wallet is not on the GigWork team list."/></Panel>;
 return <><div className="market-tabs live-toolbar">{[['cases','Review cases'],['disputes','Job disputes'],['reviewers','Reviewers'],['agents','AI agents'],['bonuses','Bonus approvals'],['vault','Bonus budget'],['payouts','Failed payouts'],['log','Action log']].map(([id,t])=><button key={id} className={tab===id?'active':''} onClick={()=>setTab(id)}>{t}</button>)}</div>
  {tab==='cases'&&<TeamCases session={session} notify={notify}/>}
  {tab==='disputes'&&<TeamDisputes live={live} notify={notify}/>}
  {tab==='reviewers'&&<Reviewers session={session} notify={notify}/>}
  {tab==='agents'&&<AgentRegistration session={session} notify={notify}/>}
  {tab==='bonuses'&&<BonusApprovals session={session} notify={notify}/>}
  {tab==='vault'&&<BonusVault session={session}/>}
  {tab==='payouts'&&<FailedPayouts session={session} notify={notify}/>}
  {tab==='log'&&<ActionLog session={session}/>}
 </>;
}

function randomSecret(){const bytes=new Uint8Array(32);crypto.getRandomValues(bytes);return [...bytes].map(x=>x.toString(16).padStart(2,'0')).join('')}
function AgentRegistration({session,notify}){
 const [name,setName]=useState('Derek'),[profile,setProfile]=useState('judge'),[walletAddress,setWalletAddress]=useState(''),[runtimeUrl,setRuntimeUrl]=useState(''),[identity,setIdentity]=useState(null),[showSecret,setShowSecret]=useState(false),[busy,setBusy]=useState(false),[registered,setRegistered]=useState(false),[error,setError]=useState('');
 const webhookUrl=runtimeUrl.trim().replace(/\/+$/,'')?`${runtimeUrl.trim().replace(/\/+$/,'')}/webhooks/${profile}`:'';
 const configText=identity?`Append this UUID to the backend's comma-separated GIGWORK_RUNTIME_AGENT_IDS value:\n${identity.id}\n\nSet these GAR values:\n${profile.toUpperCase()}_AGENT_ID=${identity.id}\n${profile.toUpperCase()}_WEBHOOK_SECRET=${identity.secret}`:'';
 function prepare(){if(!globalThis.crypto?.randomUUID||!globalThis.crypto?.getRandomValues){setError('This browser cannot securely generate agent credentials. Open GigWork in a modern browser over HTTPS.');return}setError('');setIdentity({id:crypto.randomUUID(),secret:randomSecret()});setRegistered(false);setShowSecret(true)}
 async function register(e){e.preventDefault();if(!identity||busy)return;setBusy(true);setError('');try{await team.registerAgent(session.token,identity.id,{name:name.trim(),slug:profile,walletAddress:walletAddress.trim(),webhookUrl,webhookSecret:identity.secret,enabled:true});setRegistered(true);notify(`${name.trim()} registered as ${profile}.`)}catch(err){setError(errorMessage(err))}finally{setBusy(false)}}
 return <Panel title="Register an AI agent" subtitle="Connect a GAR worker to GigWork. Only the team wallet can register agents.">
  <div className="inline-notice blue"><Bot size={18}/><p><b>Derek uses the Judge runtime profile.</b> GAR currently supports Judge, Verify, Test, and Label profiles. The selected profile determines the webhook path and which GAR environment variables to configure.</p></div>
  <form className="live-text-action" onSubmit={register}>
   <div className="form-grid"><label className="form-field">Agent name<input value={name} onChange={e=>setName(e.target.value)} required minLength={2} maxLength={80}/></label><label className="form-field">GAR profile<select value={profile} onChange={e=>{setProfile(e.target.value);setIdentity(null);setRegistered(false)}}><option value="judge">Judge</option><option value="verify">Verify</option><option value="test">Test</option><option value="label">Label</option></select></label><label className="form-field">Agent wallet address<input value={walletAddress} onChange={e=>setWalletAddress(e.target.value)} required placeholder="0x…" autoComplete="off" spellCheck="false"/></label><label className="form-field">GAR public URL<input value={runtimeUrl} onChange={e=>{setRuntimeUrl(e.target.value);setRegistered(false)}} required type="url" placeholder="https://your-gar-service.onrender.com"/><small>Webhook URL: {webhookUrl||'https://…/webhooks/judge'}</small></label></div>
   {!identity?<Button type="button" className="small" onClick={prepare}><ShieldCheck size={15}/>Generate Derek’s setup credentials</Button>:<>
    <div className="inline-notice yellow"><ShieldCheck size={18}/><p><b>Configure both services before registering.</b> Append the UUID to the backend’s comma-separated `GIGWORK_RUNTIME_AGENT_IDS`, set the two GAR values below, then deploy both services. Registration is rejected until the UUID is in the backend runtime allowlist.</p><button className="text-link" type="button" onClick={()=>{if(!navigator.clipboard?.writeText){setError('Clipboard access is unavailable; copy the values shown below.');return}navigator.clipboard.writeText(configText).then(()=>notify('Runtime environment values copied.')).catch(()=>setError('Could not copy to clipboard; copy the values below.'))}}><Copy size={14}/>Copy runtime values</button></div>
    <div className="agent-credentials"><div><span>Agent UUID</span><code>{identity.id}</code></div><div><span>Webhook secret</span><code>{showSecret?identity.secret:'••••••••••••••••••••••••••••••••••••••••••••••••••••••••••••••••'}</code><button className="text-link" type="button" onClick={()=>setShowSecret(!showSecret)}>{showSecret?'Hide':'Reveal'}</button></div><div><span>GAR webhook URL</span><code>{webhookUrl||'Enter the GAR public URL above'}</code></div></div>
    {error&&<p className="form-error" role="alert">{error}</p>}{registered&&<div className="inline-notice blue"><ShieldCheck size={18}/><p><b>{name} is registered.</b> Keep the webhook secret in GAR’s `{profile.toUpperCase()}_WEBHOOK_SECRET` environment variable. GigWork does not show it again after you leave this page.</p></div>}
    <div className="dialog-actions"><Button type="button" className="small" variant="outline" onClick={prepare}>Regenerate credentials</Button><Button type="submit" className="small" disabled={busy||registered||!name.trim()||!walletAddress||!webhookUrl}>{busy?'Registering…':registered?'Registered':'Register agent'}</Button></div>
   </>}
  </form>
 </Panel>;
}

function TeamCases({session,notify}){
 const cases=useLoader(()=>team.reviews(session.token),[]);const[selected,setSelected]=useState(null);
 return <><Panel title="Open review cases" subtitle="Escalated cases need the team. The team can also step in on any open case." action={<button className="text-link" onClick={cases.reload}><RefreshCcw size={14}/>Refresh</button>}>{cases.error?<ErrorNotice message={cases.error} onRetry={cases.reload}/>:!cases.data?<p className="live-loading">Loading…</p>:cases.data.length?<CaseTable items={cases.data} onOpen={setSelected}/>:<Empty title="No open cases" text="Disputes and rejected tasks sent to review appear here."/>}</Panel>
 {selected&&<CaseModal id={selected} load={()=>team.review(session.token,selected)} resolve={body=>team.resolveReview(session.token,selected,body)} notify={notify} onClose={()=>setSelected(null)} onResolved={()=>{setSelected(null);cases.reload()}}/>}</>;
}

function Reviewers({session,notify}){
 const list=useLoader(()=>team.reviewers(session.token),[]);const[user,setUser]=useState(''),[busy,setBusy]=useState(false);
 async function add(e){e.preventDefault();if(busy||!user.trim())return;setBusy(true);try{await team.addReviewer(session.token,user.trim());notify('Reviewer added.');setUser('');list.reload()}catch(err){notify(errorMessage(err))}finally{setBusy(false)}}
 return <Panel title="Independent reviewers" subtitle="Cases are drawn at random from active reviewers, excluding the client and worker on the case.">
  <form className="share-bar" onSubmit={add}><input value={user} onChange={e=>setUser(e.target.value)} placeholder="@handle or 0x wallet" aria-label="Reviewer handle or wallet"/><Button type="submit" className="small" disabled={busy||!user.trim()}><UserPlus size={15}/>Add reviewer</Button></form>
  {list.error?<ErrorNotice message={list.error} onRetry={list.reload}/>:!list.data?<p className="live-loading">Loading…</p>:list.data.length?<div className="work-table">{list.data.map(r=><div className="work-row" key={r.userId}><div><b>{r.handle||r.wallet}</b><span className="mono">{r.wallet}</span></div><span>{r.assigned} open · {r.resolved} resolved</span><span>{r.active?'Active':'Inactive'}</span>{r.active?<button className="text-link" onClick={async()=>{try{await team.deactivateReviewer(session.token,r.userId);notify('Reviewer deactivated; their open cases will be redrawn.');list.reload()}catch(e){notify(errorMessage(e))}}}>Deactivate</button>:<button className="text-link" onClick={async()=>{try{await team.addReviewer(session.token,r.wallet);list.reload()}catch(e){notify(errorMessage(e))}}}>Reactivate</button>}</div>)}</div>:<Empty title="No reviewers yet" text="Without reviewers, every case goes straight to the team."/>}
 </Panel>;
}

// Referral bonuses wait here until a team wallet approves them; the counts show only third-party work.
function BonusApprovals({session,notify}){
 const list=useLoader(()=>team.referralBonuses(session.token),[]);const[busy,setBusy]=useState('');
 async function decide(id,decision){if(busy)return;setBusy(id);try{await team.reviewBonus(session.token,id,decision);notify(decision==='approve'?'Bonus approved. The recipient can claim it now.':'Bonus rejected.');list.reload()}catch(e){notify(errorMessage(e))}finally{setBusy('')}}
 return <Panel title="Referral bonus approvals" subtitle="A bonus is created once the invitee has enough paid work from distinct clients not linked to either wallet. Check the pattern before approving." action={<button className="text-link" onClick={list.reload}><RefreshCcw size={14}/>Refresh</button>}>
  {list.error?<ErrorNotice message={list.error} onRetry={list.reload}/>:!list.data?<p className="live-loading">Loading…</p>:list.data.length?<div className="work-table">{list.data.map(b=><div className="work-row" key={b.id}><div><b>{b.role==='referrer'?'Referrer':'Invitee'} · {b.recipient}</b><span>Invitee {b.referee} · {b.qualifyingWork} qualifying pieces from {b.distinctClients} clients · {date(b.createdAt)}</span>{b.clients?.map(c=><span key={c.wallet} className="mono">{c.counted?'✓':'✗'} {c.who.length>20?`${c.who.slice(0,6)}…${c.who.slice(-4)}`:c.who} · joined {date(c.joinedAt)} · {c.items} items · paid {c.otherWorkers} other workers</span>)}</div><strong>{b.amount}<small>USDG</small></strong><button className="text-link" disabled={busy===b.id} onClick={()=>decide(b.id,'reject')}>Reject</button><Button className="small" disabled={busy===b.id} onClick={()=>decide(b.id,'approve')}>Approve</Button></div>)}</div>:<Empty title="Nothing to review" text="No referral bonuses are waiting for approval."/>}
 </Panel>;
}

function FailedPayouts({session,notify}){
 const list=useLoader(()=>team.failedPayouts(session.token),[]);const[busy,setBusy]=useState('');
 async function retry(id){if(busy)return;setBusy(id);try{await team.retryPayout(session.token,id);notify('Payout queued again.');list.reload()}catch(e){notify(errorMessage(e))}finally{setBusy('')}}
 return <Panel title="Failed payouts" subtitle="A payout fails when its transfer reverts, for example if the token issuer froze the recipient. Fix the cause, then retry. Every retry is logged." action={<button className="text-link" onClick={list.reload}><RefreshCcw size={14}/>Refresh</button>}>
  {list.error?<ErrorNotice message={list.error} onRetry={list.reload}/>:!list.data?<p className="live-loading">Loading…</p>:list.data.length?<div className="work-table">{list.data.map(t=><div className="work-row" key={t.id}><div><b>{t.kind.replace(/_/g,' ')} · {t.escrowKind.replace(/_/g,' ')}</b><span className="mono">{t.recipient}</span><span>{(t.error||'').slice(0,140)}</span></div><strong>{t.amount}<small>USDG</small></strong><span>{date(t.failedAt)}</span><Button className="small" disabled={busy===t.id} onClick={()=>retry(t.id)}>Retry</Button></div>)}</div>:<Empty title="No failed payouts" text="Every escrow payout has been sent or is on its way."/>}
 </Panel>;
}

function ActionLog({session}){
 const list=useLoader(()=>team.actions(session.token),[]);
 return <Panel title="Team action log" subtitle="Dispute rulings, reviewer changes, bonus decisions and payout retries, newest first." action={<button className="text-link" onClick={list.reload}><RefreshCcw size={14}/>Refresh</button>}>
  {list.error?<ErrorNotice message={list.error} onRetry={list.reload}/>:!list.data?<p className="live-loading">Loading…</p>:list.data.length?<ol className="live-events">{list.data.map(a=><li key={a.id}><span className="mono">{date(a.at)}</span>{a.action.replace(/[._]/g,' ')} · by {a.by.slice(0,6)}…{a.by.slice(-4)}</li>)}</ol>:<Empty title="No team actions yet" text="Team actions will be listed here."/>}
 </Panel>;
}

function BonusVault({session}){
 const{config}=useConfig();const vault=useLoader(()=>team.bonusVault(session.token),[]);const v=vault.data;
 return <Panel title="Referral bonus budget" subtitle="A separate escrow wallet that pays referral bonuses. It never touches client escrow. Fund it by sending USDG to its address." action={<button className="text-link" onClick={vault.reload}><RefreshCcw size={14}/>Refresh</button>}>
  {vault.error?<ErrorNotice message={vault.error} onRetry={vault.reload}/>:!v?<p className="live-loading">Loading…</p>:<><div className="metric-grid three live-metrics"><div><span>Balance</span><b>{v.balance??'—'} USDG</b></div><div><span>Available</span><b>{v.available??'—'} USDG</b></div><div><span>Paid out</span><b>{v.paid} USDG · {v.paidCount}</b></div></div><div className="handle-current"><Wallet size={18}/><AddressLink config={config} address={v.address}/><CopyButton text={v.address} label="Copy address"/></div></>}
 </Panel>;
}

function CaseModal({id,load,resolve,notify,onClose,onResolved}){
 const data=useLoader(load,[id]);const[outcome,setOutcome]=useState(''),[share,setShare]=useState('50'),[note,setNote]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const d=data.data,s=d?.subject;
 async function submit(e){e.preventDefault();if(busy||!outcome||!note.trim())return;setBusy(true);setError('');try{await resolve({outcome,note:note.trim(),...(outcome==='split'?{workerShareBps:Math.round(Number(share)*100)}:{})});notify('Case resolved. Escrow settlement has started.');onResolved()}catch(err){setError(errorMessage(err));setBusy(false)}}
 return <Modal wide title={s?.title||'Review case'} onClose={onClose}><div className="dialog-body">{!d?(data.error?<ErrorNotice message={data.error}/>:<p className="live-loading">Loading case…</p>):<>
  <div className="detail-kicker"><StatusPill map={REVIEW_STATUS} value={d.case.status}/><span>{subjectLabel[d.case.subjectKind]} · {s.amount} USDG · client {s.client} · worker {s.worker}</span></div>
  <div className="task-instructions"><h4>Brief</h4><p className="live-description">{s.brief}</p>{s.criteria&&<ul>{s.criteria.map(c=><li key={c}>{c}</li>)}</ul>}</div>
  <div className="inline-notice coral"><Flag size={18}/><p><b>{d.case.openedByClient?'Client':'Worker'}’s reason</b><br/>{d.reason}</p></div>
  {s.kind==='assignment'&&<div className="live-history"><h4>Item</h4><p className="live-description">{s.prompt}</p>{s.options?.length>0&&<p className="field-note">Options: {s.options.join(' · ')}</p>}<h4>Worker’s answer</h4><p><b>{s.response?.choice}</b>{s.response?.answer?` — ${s.response.answer}`:''}</p>{s.rejectionReason&&<><h4>Client’s rejection</h4><p>{s.rejectionReason}</p></>}</div>}
  {s.kind==='job'&&<div className="live-history"><h4>Submissions & feedback</h4><Timeline submissions={s.submissions} revisions={s.revisions}/></div>}
  {s.kind==='milestone'&&<div className="live-history"><h4>Deliveries & feedback</h4>{s.thread?.length?<ol className="live-timeline">{s.thread.map((t,i)=><li key={i} className={t.type==='feedback'?'revision':''}><span className="mono">{t.type==='submission'?'DELIVERY':'CHANGES REQUESTED'} · {date(t.at)}</span>{t.type==='submission'?<><b>{t.summary}</b><pre className="live-deliverable">{t.deliverable}</pre>{t.evidence?.map(u=><a key={u} href={u} target="_blank" rel="noreferrer noopener">{u}<ExternalLink size={12}/></a>)}</>:<p>{t.text}</p>}</li>)}</ol>:<p className="field-note">Nothing was delivered.</p>}</div>}
  {d.case.status==='resolved'?<div className="inline-notice blue"><Gavel size={18}/><p>Resolved: {d.case.resolution}. {d.note}</p></div>:<form className="live-text-action" onSubmit={submit}><fieldset className="live-outcome"><legend>Decision</legend>
   <label className={outcome==='pay_worker'?'selected':''}><input type="radio" name="outcome" checked={outcome==='pay_worker'} onChange={()=>setOutcome('pay_worker')}/>Pay the worker {s.amount} USDG</label>
   <label className={outcome==='refund_client'?'selected':''}><input type="radio" name="outcome" checked={outcome==='refund_client'} onChange={()=>setOutcome('refund_client')}/>{s.kind==='assignment'?'Uphold the rejection (not paid)':`Refund the client ${s.amount} USDG`}</label>
   {d.allowsSplit&&<label className={outcome==='split'?'selected':''}><input type="radio" name="outcome" checked={outcome==='split'} onChange={()=>setOutcome('split')}/>Split: worker gets <input className="split-input" inputMode="decimal" value={share} onChange={e=>setShare(e.target.value.replace(/[^\d.]/g,''))} onFocus={()=>setOutcome('split')}/>%</label>}
  </fieldset><label className="form-field">Decision note<textarea value={note} onChange={e=>setNote(e.target.value)} maxLength={10000} placeholder="Explain the decision against the brief."/></label>{error&&<p className="form-error" role="alert">{error}</p>}<div className="dialog-actions"><Button type="button" className="small" variant="outline" onClick={onClose}>Cancel</Button><Button type="submit" className="small" disabled={busy||!outcome||!note.trim()}><Gavel size={15}/>{busy?'Resolving…':'Resolve and settle'}</Button></div></form>}
 </>}</div></Modal>;
}
