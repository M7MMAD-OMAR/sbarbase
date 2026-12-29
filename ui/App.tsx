import {Component,lazy,Suspense,useEffect,useMemo,useRef,useState} from 'react';
import type {ReactNode} from 'react';
import type {Session} from '@supabase/supabase-js';
import {Activity as ActivityIcon,Bell,Bot,CircleArrowUp,Folder,LogOut,Plus,Settings,Users,Server} from 'lucide-react';
import {api,auth,managementPolicy,telegramClient,updatesApi,useData,type Api,type Organization,type Project,type Environment} from './api';
import {Brand} from './Brand';
import {Attribution} from './Attribution';
import {AcceptInvitation,JoinInvitation,inviteToken} from './Invite';
import {createSessionStorage,startingSession} from './session-storage';
import {notificationText} from './mail';
import {DeploymentSetup,deploymentSetupClient} from './DeploymentSetup';
import {UpdateBanners,Updates,UpdatesProvider} from './Updates';
import {Empty,ErrorMessage,Loading,NameForm,Refresh,ThemeControl} from './components';
/** Pages load on demand: each is a lazy chunk like Connection below, so a visit parses the
 * shell and the page it opens instead of every page. Three stay in the shell chunk because
 * the shell needs their module: the invitation flow routes the first screen with inviteToken,
 * the updates page shares its module with the provider and banners rendered around the whole
 * console, and the deployment wizard shares the client the shell builds for the open
 * environment. */
const Login=lazy(()=>import('./Login').then(module=>({default:module.Login})));
const Projects=lazy(()=>import('./Projects').then(module=>({default:module.Projects})));
const Environments=lazy(()=>import('./Environments').then(module=>({default:module.Environments})));
const Activity=lazy(()=>import('./Activity').then(module=>({default:module.Activity})));
const Team=lazy(()=>import('./Team').then(module=>({default:module.Team})));
const ServerHealth=lazy(()=>import('./ServerHealth').then(module=>({default:module.ServerHealth})));
const AccessTokens=lazy(()=>import('./AccessTokens').then(module=>({default:module.AccessTokens})));
const OrganizationSettings=lazy(()=>import('./OrganizationSettings').then(module=>({default:module.OrganizationSettings})));
const MfaGate=lazy(()=>import('./Mfa').then(module=>({default:module.MfaGate})));
const MfaSettings=lazy(()=>import('./Mfa').then(module=>({default:module.MfaSettings})));
const Notifications=lazy(()=>import('./Notifications').then(module=>({default:module.Notifications})));
/** The operator's last-resort view of notifications: when every channel is down this count
 * is what still moves. Read only, refreshed once a minute, and absent when unreadable. */
function NotificationCount({request}:{request:Api}){
 const result=useData<{data:{undelivered:number}}>(signal=>request('/notifications','GET',undefined,signal),[request]);
 useEffect(()=>{const timer=setInterval(()=>result.refresh(),60000);return()=>clearInterval(timer);},[]);
 const count=result.data?.data.undelivered;
 return count===undefined?null:<p className="small muted" role="status">{notificationText(count)}</p>;
}
const Connection=lazy(()=>import('./Connection').then(module=>({default:module.Connection})));
/** Fetch the two likely first screens without blocking anything: the sign-in page for a
 * fresh visit, the projects page behind a stored sign-in. A modulepreload link cannot do
 * this: the chunk names are hashed per build, so the page cannot name the first screen's
 * chunk, and which screen comes first is known only after the stored sign-in is checked.
 * The idle import starts the download while that check runs. A prefetch that
 * fails is not an error: the page then loads on demand when it is opened. */
function prefetchFirstScreens():void{
 const run=()=>{void import('./Login').catch(()=>{});void import('./Projects').catch(()=>{});};
 if('requestIdleCallback' in window)requestIdleCallback(run);else setTimeout(run,300);
}
class ConnectionBoundary extends Component<{children:ReactNode},{failed:boolean}>{
 state={failed:false};
 static getDerivedStateFromError(){return {failed:true};}
 render(){return this.state.failed?<section role="alert"><p>The connection workspace could not load. Reload the console to try again.</p><button onClick={()=>location.reload()}>Reload console</button></section>:this.props.children;}
}
function navigate(action:()=>void):boolean{
 if(!window.dispatchEvent(new Event('sbarbase:before-navigate',{cancelable:true})))return false;
 action();return true;
}

function Console({session}:{session:Session}){
 const request=useMemo(()=>api(session.access_token),[session.access_token]);
 const organizations=useData<{data:Organization[];operator?:boolean}>(signal=>request('/organizations','GET',undefined,signal),[request]);
 const [creating,setCreating]=useState(false),[dashboardEnvironment,setDashboardEnvironment]=useState<string>();
 const [selected,setSelected]=useState(''),[project,setProject]=useState<Project>(),[environment,setEnvironment]=useState<Environment>(),[requestedView,setView]=useState<'projects'|'team'|'settings'|'activity'|'updates'|'server'|'notifications'|'security'|'tokens'>('projects');
 const [projectOrganization,setProjectOrganization]=useState(''),[setupOpen,setSetupOpen]=useState(false);
 // The update routes read the token on every call, so a refresh during a long restart
 // neither restarts the watch nor sends a stale token.
 const dashboardTab=useRef<Window|null>(null);
 useEffect(()=>()=>{dashboardTab.current?.close();},[]);
 const token=useRef(session.access_token);token.current=session.access_token;
 const updatesClient=useMemo(()=>updatesApi(()=>token.current),[]);
 const notificationsClient=useMemo(()=>telegramClient(()=>token.current),[]);
 const [operator,setOperator]=useState(false);
 useEffect(()=>{if(organizations.data)setOperator(Boolean(organizations.data.operator));},[organizations.data]);
 const organization=organizations.data?.data.find(item=>item.id===selected)??organizations.data?.data[0];
 const resetHome=()=>{dashboardTab.current?.close();dashboardTab.current=null;setDashboardEnvironment(undefined);setSetupOpen(false);setProject(undefined);setProjectOrganization('');setEnvironment(undefined);setView('projects');};
 const home=()=>navigate(resetHome);
 const canAudit=organization?.role==='owner'||organization?.role==='admin';
 const owner=organization?.role==='owner';
 const unavailableView=((requestedView==='team'||requestedView==='activity')&&!canAudit)||(requestedView==='settings'&&!owner)||((requestedView==='updates'||requestedView==='server'||requestedView==='notifications')&&!operator);
 const view=unavailableView?'projects':requestedView;
 const activeProject=projectOrganization===organization?.id?project:undefined;
 const activeEnvironment=activeProject?environment:undefined;
 useEffect(()=>{
  const names=[activeProject?.name??organization?.name,activeEnvironment?.name]
   .filter((name):name is string=>!!name).map(name=>name.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,'').trim()).filter(Boolean);
  document.title=names.length?names.join(' / ')+' | Sbarbase':'Sbarbase';
  return()=>{document.title='Sbarbase';};
 },[organization?.name,activeProject?.name,activeEnvironment?.name]);
 const switchProjects=useData<{organization:string;items:Project[]}>(async signal=>({organization:organization?.id??'',items:organization?(await request(`/organizations/${organization.id}/projects`,'GET',undefined,signal) as {data:Project[]}).data:[]}),[organization?.id,request]);
 const switchEnvironments=useData<{project:string;items:Environment[]}>(async signal=>({project:activeProject?.id??'',items:activeProject?(await request(`/projects/${activeProject.id}/environments`,'GET',undefined,signal) as {data:Environment[]}).data:[]}),[activeProject?.id,request]);
 const projectChoices=switchProjects.data?.organization===organization?.id?switchProjects.data?.items??[]:[];
 const environmentChoices=switchEnvironments.data?.project===activeProject?.id?switchEnvironments.data?.items??[]:[];
 useEffect(()=>{if(!environmentChoices.some(item=>['queued','running'].includes(item.state??'')))return;const timer=setTimeout(switchEnvironments.refresh,3000);return()=>clearTimeout(timer);},[switchEnvironments.data]);
 const setupClient=useMemo(()=>activeEnvironment?deploymentSetupClient(activeEnvironment.id,()=>token.current):null,[activeEnvironment?.id]);
 useEffect(()=>setSetupOpen(false),[activeEnvironment?.id]);
 const openView=(next:typeof requestedView)=>{if(home())setView(next);};
 const viewLabels={projects:'Projects',team:'Team',settings:'Settings',activity:'Activity',updates:'Updates',server:'Server',notifications:'Notifications',security:'Account security',tokens:'Access tokens'};
 // The update state lives in UpdatesProvider, so its polls render only the banner and the page.
 return <UpdatesProvider client={updatesClient} enabled={operator}><div className="app-shell"><a className="skip" href="#content">Skip to content</a><aside>
 <Brand/><div className="workspace-picker"><label htmlFor="organization">Organization</label><select id="organization" value={organization?.id??''} disabled={!organizations.data?.data.length} onChange={event=>{const next=event.target.value;if(!navigate(()=>{setSelected(next);resetHome();}))event.target.value=organization?.id??'';}}>{organizations.data?.data.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select>
 <label htmlFor="project-switch">Project</label><select id="project-switch" value={activeProject?.id??''} disabled={!projectChoices.length} onChange={event=>{const next=projectChoices.find(item=>item.id===event.target.value);if(!next||next.id===activeProject?.id)return;if(!navigate(()=>{dashboardTab.current?.close();dashboardTab.current=null;setDashboardEnvironment(undefined);setProject(next);setProjectOrganization(organization!.id);setEnvironment(undefined);setView('projects');}))event.target.value=activeProject?.id??'';}}><option value="">Select project</option>{projectChoices.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select>
 <label htmlFor="environment-switch">Environment</label><select id="environment-switch" value={activeEnvironment?.id??''} disabled={!environmentChoices.length} onChange={event=>{const next=environmentChoices.find(item=>item.id===event.target.value&&item.state==='succeeded');if(next&&!navigate(()=>{setEnvironment(next);setView('projects');}))event.target.value=activeEnvironment?.id??'';}}><option value="">Select environment</option>{environmentChoices.map(item=><option key={item.id} value={item.id} disabled={item.state!=='succeeded'}>{item.name}</option>)}</select>
 <ErrorMessage message={switchProjects.error||switchEnvironments.error}/>{(switchProjects.error||switchEnvironments.error)&&<button onClick={()=>{switchProjects.refresh();switchEnvironments.refresh();}}>Retry workspace</button>}</div>
 {organizations.data?.operator&&(creating?<NameForm label="Organization name" onCancel={()=>setCreating(false)} onSubmit={async name=>{const created=await request('/organizations','POST',{name}) as {id:string};setCreating(false);setSelected(created.id);home();organizations.refresh();}}/>:<button className="new-organization" onClick={()=>setCreating(true)}><Plus aria-hidden="true"/>New organization</button>)}
 <nav aria-label="Main"><div className="nav-group"><p className="nav-group-label">Workspace</p>
 <button className={view==='projects'?'selected':''} aria-current={view==='projects'?'page':undefined} onClick={home}><Folder aria-hidden="true"/>Projects</button>
 {canAudit&&<button className={view==='team'?'selected':''} aria-current={view==='team'?'page':undefined} onClick={()=>openView('team')}><Users aria-hidden="true"/>Team</button>}
 {owner&&<button className={view==='settings'?'selected':''} aria-current={view==='settings'?'page':undefined} onClick={()=>openView('settings')}><Settings aria-hidden="true"/>Settings</button>}
 {canAudit&&<button className={view==='activity'?'selected':''} aria-current={view==='activity'?'page':undefined} onClick={()=>openView('activity')}><ActivityIcon aria-hidden="true"/>Activity</button>}
 <button className={view==='tokens'?'selected':''} aria-current={view==='tokens'?'page':undefined} onClick={()=>openView('tokens')}><Bot aria-hidden="true"/>Access tokens</button></div>
 {operator&&<div className="nav-group"><p className="nav-group-label">Installation</p><button className={view==='server'?'selected':''} aria-current={view==='server'?'page':undefined} onClick={()=>openView('server')}><Server aria-hidden="true"/>Server</button>
 {operator&&<button className={view==='updates'?'selected':''} aria-current={view==='updates'?'page':undefined} onClick={()=>openView('updates')}><CircleArrowUp aria-hidden="true"/>Updates</button>}
 {operator&&<button className={view==='notifications'?'selected':''} aria-current={view==='notifications'?'page':undefined} onClick={()=>openView('notifications')}><Bell aria-hidden="true"/>Notifications</button>}</div>}</nav>
 <NotificationCount request={request}/><footer><Attribution/><ThemeControl/><p className="small muted">Local installation</p><button onClick={()=>openView('security')}><Settings aria-hidden="true"/>Account security</button><button onClick={()=>navigate(()=>{void auth.signOut({scope:'local'});})}><LogOut aria-hidden="true"/>Sign out</button></footer></aside>
 <div className="workspace">{operator&&<UpdateBanners onPage={view==='updates'} onOpen={()=>openView('updates')}/>}
 <header><nav className="breadcrumb" aria-label="Breadcrumb"><span>{organization?.name??'Sbarbase'}</span><span aria-hidden="true">/</span>
 {view==='projects'&&activeProject?<><button onClick={home}>Projects</button><span aria-hidden="true">/</span>{activeEnvironment?<><button onClick={()=>navigate(()=>setEnvironment(undefined))}>{activeProject.name}</button><span aria-hidden="true">/</span><span aria-current="page">{activeEnvironment.name}</span></>:<span aria-current="page">{activeProject.name}</span>}</>:<span aria-current="page">{viewLabels[view]}</span>}</nav></header>
 <main id="content"><Suspense fallback={<Loading/>}><JoinInvitation session={session} onJoined={()=>organizations.refresh()}/><ErrorMessage message={organizations.error}/>{organizations.error&&<Refresh onClick={organizations.refresh}/>}
 {view==='security'?<MfaSettings/>:view==='tokens'?(organizations.loading?<Loading/>:<AccessTokens request={request} organizations={organizations.data?.data??[]}/>):view==='server'&&operator?<ServerHealth request={request}/>:view==='notifications'&&operator?<Notifications client={notificationsClient}/>:view==='updates'&&operator?<Updates/>:organizations.loading?<Loading/>:!organization?<Empty>No organizations are assigned to your account. Contact your installation owner.</Empty>:view==='team'&&canAudit?<Team key={organization.id} organization={organization} request={request}/>:view==='settings'&&owner?<OrganizationSettings key={organization.id} organization={organization} request={request} onChanged={()=>{home();organizations.refresh();}}/>:view==='activity'&&canAudit?<Activity key={organization.id} organization={organization} request={request} self={session.user.id}/>:activeEnvironment?<>{operator&&<button type="button" className="setup-toggle" onClick={()=>navigate(()=>setSetupOpen(current=>!current))}>{setupOpen?'Back to connection':'Domain and email setup'}</button>}{setupOpen&&operator&&setupClient?<DeploymentSetup key={activeEnvironment.id} environmentName={activeEnvironment.name} client={setupClient}/>:<ConnectionBoundary key={activeEnvironment.id}><Connection key={activeEnvironment.id} environment={activeEnvironment} organization={organization} request={request} onBack={()=>setEnvironment(undefined)}/></ConnectionBoundary>}</>:activeProject?<Environments key={activeProject.id} project={activeProject} autoOpenEnvironment={dashboardEnvironment} autoOpenTab={dashboardTab.current} onCancelAutoOpen={()=>{dashboardTab.current=null;setDashboardEnvironment(undefined);}} organization={organization} request={request} onBack={home} onSelect={setEnvironment}/>:<Projects key={organization.id} organization={organization} request={request} onSelect={(next,createdEnvironment,tab)=>{dashboardTab.current=tab??null;setDashboardEnvironment(createdEnvironment);setProject(next);setProjectOrganization(organization.id);setEnvironment(undefined);switchProjects.refresh();}}/>}</Suspense></main></div></div></UpdatesProvider>;
}
function ManagementGate({session}:{session:Session}){
 const policy=useData(signal=>managementPolicy(undefined,signal),[session.access_token]);
 const authorized=useRef(false);if(policy.data)authorized.current=policy.data.authorized;
 if(policy.loading&&authorized.current)return <Console session={session}/>;
 if(policy.loading)return <Checking/>;
 if(policy.error)return <main className="auth-layout"><ErrorMessage message={policy.error}/><Refresh onClick={policy.refresh}/><button onClick={()=>void auth.signOut({scope:'local'})}>Sign out</button></main>;
 if(policy.data?.authorized)return <Console session={session}/>;
 if(policy.data&&!policy.data.needs_mfa)return <main className="auth-layout"><p>Your management session ended. Sign in again to continue.</p><button onClick={()=>void auth.signOut({scope:'local'})}>Back to sign in</button></main>;
 return <Suspense fallback={<Checking/>}><MfaGate onVerified={policy.refresh}/></Suspense>;
}
/** While the stored sign-in is checked: an empty screen, and a loading line only if the check takes a moment. */
function Checking(){
 const [slow,setSlow]=useState(false);
 useEffect(()=>{const timer=setTimeout(()=>setSlow(true),250);return()=>clearTimeout(timer);},[]);
 return <main className="auth-layout" aria-busy="true">{slow&&<Loading/>}</main>;
}
export function App(){
 // undefined: a stored sign-in is still being checked, so neither the sign-in page nor the console shows yet.
 const [session,setSession]=useState<Session|null|undefined>(()=>startingSession(createSessionStorage())==='checking'?undefined:null),[signIn,setSignIn]=useState(false);
 useEffect(()=>{const {data}=auth.onAuthStateChange((_event,next)=>setSession(next));return()=>data.subscription.unsubscribe();},[]);
 useEffect(prefetchFirstScreens,[]);
 const token=inviteToken();
 if(session===undefined)return <Checking/>;
 return session?<ManagementGate session={session}/>:token&&!signIn?<AcceptInvitation token={token} onSignIn={()=>setSignIn(true)}/>:<Suspense fallback={<Checking/>}><Login/></Suspense>;
}
