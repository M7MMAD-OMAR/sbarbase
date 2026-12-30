import {Database,type SQLQueryBindings,type Statement} from 'bun:sqlite';
import {ENVIRONMENT_LIMIT,GATEWAY} from '../gateway/shares';
import {DEFAULT_NEW_MODE,HOLD_MS,ON_DEMAND_BY_DEFAULT,ON_DEMAND_SERVICES,WAKES_PER_HOUR,WAKE_WINDOW_MS,idleMinutes,isMode,validIdleMinutes,type Mode,type OnDemandService} from './on-demand-policy';
import {NOTIFY_EVERY_MS,UNUSED_CEILING_DAYS,UNUSED_FLOOR_DAYS,unusedDays} from './service-hints';
import {validatePlacement,validatePlacementTransition,resolveRuntimePlacement,placementServices,type RuntimePlacement,type RuntimeRouting} from './placement';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import {chmodSync} from 'node:fs';
import {ManagementSecurity} from './management-security';
import {requireCurrentManagement} from './management-context';
import {captureLifecycleAuthorization,requireLifecycleAuthorization,type LifecycleAuthorizationStore} from './lifecycle-authority';
import {type LifecycleAdmission,type LifecycleResource,type LifecycleOperation,type LifecycleState,RETENTION_MS,DURABLE_COVERAGE,InventoryRefusal,inventoryDigest,placementDigest,validateLifecycleCoverage} from './lifecycle-contract';

export type MembershipRole = 'owner' | 'admin' | 'viewer';
type Project = {id:string;organization:string;name:string};
export type ArchivedProject=Project&{archived_at:number;retained_environments:number};
export type AgentDirectoryEntry={organization:string;organization_name:string;role:MembershipRole;project:string;project_name:string;
  environment:string;environment_name:string;runtime:string|null;state:string|null;created_at:number|null};
type Environment = {id:string;project:string;name:string};
/** One environment with its provisioning state, so a listing needs no per row request. */
export type EnvironmentStatus = Environment&{state:string|null;attempt:number|null;failure:ProvisionFailure|null};
/** The authorized Studio switcher reads metadata only, without starting another runtime. */
export type StudioNavigation = {
  current:{organization:{id:string;name:string};project:{id:string;name:string};environment:{id:string;name:string}};
  organizations:{id:string;name:string}[];
  projects:{id:string;name:string}[];
  environments:{id:string;name:string;ready:boolean;state:string}[];
  selection:{organization:string;project:string|null};
};
export type ProvisionFailure = 'capacity_exceeded' | 'runtime_failed';
export type ProvisionJob = {environment:string;runtime:string;actor:string;organization:string;state:string;attempt:number;claim:string|null;failure:ProvisionFailure|null};

export type NotificationSeverity = 'info' | 'warning' | 'critical';
export type NotificationChannel = 'email' | 'webhook' | 'telegram';
export type NotificationOutcome = 'delivered' | 'transient' | 'failed';
export type NotificationKind = keyof typeof NOTIFICATION_DETAIL_KEYS;
/** Closed reason enum. The fine admission reason (`memory_headroom` and the rest) is
 * produced by the admission gates. Exit code 75 is the whole protocol a refused child may
 * publish, so a capacity refusal keeps its fine reason by recording the value the producer
 * published, and records `unrecorded` when no producer value reached this point. */
export type NotificationReason = typeof NOTIFICATION_REASONS[number];
export type NotificationDetail = Record<string,string|number|boolean>;
export type NotificationSubject = {organization?:string;project?:string;environment?:string;runtime?:string};
export type NotificationClaim = {
  event:string; channel:NotificationChannel; claim:string; attempts:number;
  kind:NotificationKind; severity:NotificationSeverity; subject:NotificationSubject;
  actor:string; reason:NotificationReason; detail:NotificationDetail;
  at:number; last_at:number; occurrences:number; window_until:number;
};
type NotificationDue = {
  event:string; channel:NotificationChannel; attempts:number; kind:NotificationKind;
  severity:NotificationSeverity; organization:string|null; project:string|null;
  environment:string|null; runtime:string|null; actor:string; reason:NotificationReason;
  detail:string; at:number; last_at:number; occurrences:number; window_until:number;
};
export type NotificationSummary = {
  id:string; kind:NotificationKind; severity:NotificationSeverity; at:number; last_at:number;
  occurrences:number; reason:NotificationReason; window_until:number; organization:string|null;
  project:string|null; environment:string|null; runtime:string|null; channel:NotificationChannel;
  state:string; attempts:number; last_error:string|null;
};

/** Every kind of the inventory that an observable in this catalog can produce today. The
 * last three groups are produced outside the catalog, by the Python producers in
 * lab/notification_producers.py, which write through the same outbox rows. Detail keys are
 * closed per kind: a caller cannot add a field, so it cannot add a secret. */
const NOTIFICATION_DETAIL_KEYS = {
  'provision.failed':['failure','attempt'],
  'provision.capacity_refused':['failure','attempt','reason_source'],
  'provision.retry_limit':['attempt','reason_source'],
  'provision.retried':['attempt','reason_source'],
  'routing.paused':['revision'],
  'routing.resumed':['revision'],
  'membership.owner_changed':['target','role'],
  'project.ownership_changed':['from','to'],
  'notifier.channel_failed':['channel','last_error'],
  'notifier.redaction_refused':['refused_event','refused_kind'],
  'installation.started':['stage'],
  'installation.stopped':['stage'],
  'installation.start_failed':['stage'],
  'worker.restart':['restarts'],
  'worker.restart_limit':['restarts'],
  'fence.applied':['phase'],
  'fence.released':['phase'],
  'backup.export_completed':['phase'],
  'backup.export_failed':['phase'],
  'backup.completed':['environments'],
  'backup.failed':['failed'],
  'restore.verified':['status'],
  'restore.failed':['status'],
  // Written by the gateway's pressure monitor: docs/engineering/FAIR-SHARE-ADMISSION.md.
  'environment.saturated':['minutes','refused','peak','guarantee'],
  // Written by the supervisor's update channel: lab/updates.py.
  'update.available':['version','class'],
  'update.applied':['version','trigger'],
  'update.rolled_back':['version'],
  'update.rollback_failed':['version'],
  // Written by the supervisor's host watch: lab/host_watch.py.
  'host.disk_low':['filesystem','available_mib','percent'],
  'runtime.container_stopped':['container','minutes'],
  // Written by the unused service check: src/control/service-hints.ts.
  'service.unused':['service','days','memory_mib'],
} satisfies Record<string,string[]>;
const NOTIFICATION_REASONS = [
  'runtime_failed','retry_limit','retry_requested','owner_changed','ownership_changed',
  'routing_paused','routing_resumed','installation_limit','memory_headroom','disk_headroom',
  'inode_headroom','measurement_unavailable','cpu_some10','io_full10','memory_full10',
  'connection_budget','unrecorded','webhook_unreachable','webhook_timeout','webhook_status',
  'smtp_refused','smtp_temporary_failure','channel_disabled','redaction_refused',
  'operator_request','installation_failed','worker_restart','worker_restart_limit',
  'export_completed','export_failed','restore_verified','restore_failed',
  'environment_saturated','telegram_unreachable','telegram_status',
  'update_available','update_applied','update_rolled_back','update_rollback_failed',
  'disk_low','container_stopped','service_unused'] as const;
const NOTIFICATION_MAX_ATTEMPTS = 8;
const NOTIFICATION_WINDOW_SECONDS:Record<NotificationSeverity,number> = {info:3600,warning:1800,critical:300};
const NOTIFICATION_BACKOFF_SECONDS = [15,60,300,1800,7200];
const NOTIFICATION_RETENTION_MS = 30*24*60*60*1000;
const NOTIFICATION_LEASE_MS = 30000;
const NOTIFICATION_SUBJECT_PREFIX = 'e_';
/** Fail closed: a shape here means no bytes leave the process and the delivery settles failed. */
const CREDENTIAL_SHAPES:RegExp[] = [
  /postgres(ql)?:\/\//i, /sb_publishable_/i, /sb_secret_/i, /password=/i, /apikey/i,
  /authorization:/i, /BEGIN PRIVATE KEY/, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/,
  /(?<![0-9a-fA-F])[0-9a-fA-F]{64}(?![0-9a-fA-F])/, /[A-Za-z0-9_-]{32,}/,
];
/** Catalog identifiers are not credentials. Remove exactly those shapes before scanning,
 * so a uuid or a runtime identifier cannot be mistaken for a key and silence a message. */
const NOTIFICATION_IDENTIFIER = /e_[a-f0-9]{24}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
function credentialShape(value:string):boolean {
  const normalized = value.replace(NOTIFICATION_IDENTIFIER,'id');
  return CREDENTIAL_SHAPES.some(shape=>shape.test(normalized));
}

/** Internal control-plane boundary. Actor IDs must come from verified management
 * authentication, never request bodies or application JWTs. Not an HTTP API.
 * Placement and runtime credentials deliberately do not belong to ownership.
 */
/** Environments one installation may hold: src/gateway/shares.ts, beside the gateway total it sizes. */
export {ENVIRONMENT_LIMIT};

/** Bumped with each step of Catalog.migrate(). */
export const CATALOG_SCHEMA_VERSION=10;
/** What PostgREST serves for an environment with no saved Data API settings (lab/data_api.py). */
export const DATA_API_DEFAULT={schemas:['public'],extraSearchPath:['public'],maxRows:null as number|null};

export type StudioSession={runtime:string;desired:'running'|'stopped';state:'stopped'|'starting'|'running'|'failed';
  failure:string|null;updatedAt:number|null};
export type DataApiSettings={schemas:string[];extraSearchPath:string[];maxRows:number|null};
/** `served` is what PostgREST serves now, as the runtime last wrote it: the settings applied, less
 * any schema a start found missing, or the defaults. A saved change that was refused stays in the
 * other fields and is never served, not even after a restart. */
/** `report` is the last start's own account (a schema left out, settings not written), or null. */
export type DataApiState=DataApiSettings&{runtime:string;state:'default'|'pending'|'applied'|'failed';failure:string|null;updatedAt:number|null;
 served:DataApiSettings;applied:DataApiSettings;report:string|null};
/** What lab/data_api.py serves when none of the exposed schemas exists: an empty platform schema. */
export const DATA_API_EMPTY='sbarbase_empty';
export type RealtimeState={runtime:string;desired:'on'|'off';state:'off'|'pending'|'on'|'failed';failure:string|null;updatedAt:number|null};
export type HostActionKind='build_cache_clear';
export type HostActionState={state:'pending'|'running'|'done'|'failed';requestedAt:number;finishedAt:number|null;reclaimedBytes:number|null;failure:string|null};
export type InstallationServices={unusedDays:number;
 /** One switch that makes every On demand service behave as On, without touching anyone's saved choice. */
 killSwitch:boolean;
 /** The mode a new environment gets for Realtime and Edge Functions, and the quiet period it starts with. */
 defaultMode:'off'|'on_demand';idleMinutes:Record<OnDemandService,number>;
 /** An operator allows Realtime to be chosen as On demand (its wake takes longer than a client waits comfortably; see on-demand-policy.ts). */
 realtimeOnDemand:boolean;
 /** Shown read only: what the gateway enforces and cannot be changed from the console. */
 limits:{wakesPerHour:number;holdSeconds:number}};
export type ServiceModeState={mode:Mode;idleMinutes:number;/** Saved by a person or by the default for new environments; false when implied by the settings row. */saved:boolean};
export type ServiceRow={desired:'on'|'off';state:'off'|'pending'|'on'|'failed';failure:string|null;updatedAt:number|null};
export type ServicesState={runtime:string;realtime:ServiceRow;functions:ServiceRow;database:ServiceRow;cron:ServiceRow;studio:ServiceRow;
 activity:Record<string,number>;actorCanChange:boolean;
 /** The saved mode and quiet period of Realtime and Edge Functions, and whether the kill switch is on. */
 modes:Record<OnDemandService,ServiceModeState>;killSwitch:boolean;onDemandAvailable:Record<OnDemandService,boolean>};
/** The environment's JWT signing secret: never rotated, a rotation waiting or failed, or the last one done. */
export type SigningState={runtime:string;state:'never'|'pending'|'done'|'failed';failure:string|null;rotatedAt:number|null;updatedAt:number|null};
export type SignInState={runtime:string;revision:number;applied:number|null;
  state:'unconfigured'|'pending'|'applied'|'failed';failure:string|null;updatedAt:number|null};

/** `total` and `allocated` describe the whole installation, so only installation operators get them. */
export type GatewayShareState={share:number;default:number;ceiling:number;operator:boolean;total?:number;allocated?:number};

/** Which organization, project and environment owned a runtime, as a backup records it
 * (lab/recovery_bundle.py catalog_ownership). */
export type Ownership={organization:{id:string;name:string};project:{id:string;name:string};environment:{id:string;name:string}};
export type RelinkResult={organization:string;project:string;environment:string;runtime:string;state:string;
  created:{organization:boolean;project:boolean;environment:boolean}};

export type AuditEvent={at:number;actor:string;action:string;kind:'organization'|'project'|'environment';subject:string;detail:Record<string,string|number|boolean>};

const INVITATION_TTL_MS=7*24*60*60*1000;
const tokenHash=(token:string)=>createHash('sha256').update(token).digest('hex');
/** A plain email address, lower case; enough to bind an invitation, not a full RFC parser. */
export function invitationEmail(value:string):string {
  const email=typeof value==='string'?value.trim().toLowerCase():'';
  if(email.length>254||!/^[^\s@"<>()\[\],;:\\]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(email))throw new Error('Invalid email');
  return email;
}

export class Catalog {
  private db:Database;
  private storeClosed=false;
  /** The per-request gateway reads, compiled once here instead of through db.query()'s
   * statement cache. Statement objects are stateless: every value is a bound parameter,
   * so a reused statement behaves exactly like a freshly compiled one. */
  private stRuntimeReady:Statement<{environment:string},[string]>;
  private stRuntimeEpoch:Statement<{epoch:number},[string]>;
  private stRuntimeDeleted:Statement<unknown,[string,string]>;
  private stRuntimeRouting:Statement<{revision:number;maintenance:number;placement:string|null},[string]>;
  /** The gateway's per-request admission row and its between-chunks guard row (see the methods). */
  private stAdmission:Statement<{provision:string|null;lifecycle_state:string|null;epoch:number|null;deleted:string|null;revision:number|null;maintenance:number|null;placement:string|null},[string]>;
  private stGeneration:Statement<{provision:string|null;lifecycle_state:string|null;epoch:number|null},[string]>;
  readonly managementSecurity:ManagementSecurity;
  private channels:NotificationChannel[];
  private readonly lifecycleAdmission:LifecycleAdmission|undefined;
  lifecycleAuthorizationStore:LifecycleAuthorizationStore|undefined;
  /** Installed by the serving process (lab/upstream-app.ts): derives an environment's exact inventory from durable state, or refuses with a reason. */
  durableInventory:((runtime:string,installation:string)=>Promise<LifecycleResource[]>)|undefined;
  constructor(path:string,options?:{channels?:NotificationChannel[];lifecycleAdmission?:LifecycleAdmission}) {
    this.lifecycleAdmission=options?.lifecycleAdmission;
    // bun:sqlite keeps db.query() statements in an LRU of Database.MAX_QUERY_CACHE_SIZE
    // entries, 20 by default. This store compiles more than 20 distinct statements while
    // opening (schema checks, migration), and on Bun 1.3.14 a cache that has overflowed
    // once stops serving hits altogether, so every later read recompiled. Raise it once
    // per process, before any store opens, past the ~200 distinct statements src runs.
    Database.MAX_QUERY_CACHE_SIZE=Math.max(Database.MAX_QUERY_CACHE_SIZE,1024);
    this.db=new Database(path,{create:true,strict:true});
    this.managementSecurity=new ManagementSecurity(this.db);
    if(path!==':memory:') chmodSync(path,0o600);
    this.channels=options?.channels??['email','webhook','telegram'];
    if(!this.channels.length||this.channels.some(channel=>!['email','webhook','telegram'].includes(channel)))
      throw new Error('Invalid notification channel');
    this.channels=[...new Set(this.channels)];
    this.db.exec(`PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA journal_mode=DELETE;
      CREATE TABLE IF NOT EXISTS organizations(id TEXT PRIMARY KEY,name TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS installation_bootstrap(
        singleton INTEGER PRIMARY KEY CHECK(singleton=1), operation TEXT NOT NULL UNIQUE,
        actor TEXT NOT NULL, organization TEXT NOT NULL REFERENCES organizations(id));
      CREATE TABLE IF NOT EXISTS memberships(
        organization TEXT NOT NULL REFERENCES organizations(id), actor TEXT NOT NULL,
        role TEXT NOT NULL CHECK(role IN ('owner','admin','viewer')),
        PRIMARY KEY(organization,actor));
      CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY,
        organization TEXT NOT NULL REFERENCES organizations(id),name TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS environments(id TEXT PRIMARY KEY,
        project TEXT NOT NULL REFERENCES projects(id),name TEXT NOT NULL,
        UNIQUE(project,name));
      CREATE TABLE IF NOT EXISTS provision_jobs(
        environment TEXT PRIMARY KEY REFERENCES environments(id),runtime TEXT NOT NULL UNIQUE,
        actor TEXT NOT NULL,organization TEXT NOT NULL REFERENCES organizations(id),
        state TEXT NOT NULL CHECK(state IN ('queued','running','succeeded','failed','cancelled')),
        attempt INTEGER NOT NULL DEFAULT 0,claim TEXT);
      CREATE TABLE IF NOT EXISTS provision_effect_results(
        environment TEXT NOT NULL REFERENCES provision_jobs(environment), attempt INTEGER NOT NULL,
        runtime TEXT NOT NULL, claim TEXT NOT NULL, exit_code INTEGER NOT NULL CHECK(exit_code IN (0,75)),
        PRIMARY KEY(environment,attempt));
      CREATE TABLE IF NOT EXISTS provision_recovery_decisions(
        environment TEXT NOT NULL REFERENCES provision_jobs(environment),attempt INTEGER NOT NULL,
        runtime TEXT NOT NULL,claim TEXT NOT NULL,receipt_token TEXT NOT NULL,
        decision TEXT NOT NULL CHECK(decision IN ('retry','failed')),
        PRIMARY KEY(environment,attempt));
      CREATE TABLE IF NOT EXISTS runtime_routing(
        runtime TEXT PRIMARY KEY REFERENCES provision_jobs(runtime),
        revision INTEGER NOT NULL CHECK(revision>0),
        maintenance INTEGER NOT NULL CHECK(maintenance IN (0,1)),placement TEXT);
      CREATE TABLE IF NOT EXISTS studio_sessions(
        runtime TEXT PRIMARY KEY REFERENCES provision_jobs(runtime),
        desired TEXT NOT NULL CHECK(desired IN ('running','stopped')),
        state TEXT NOT NULL CHECK(state IN ('stopped','starting','running','failed')),
        failure TEXT, actor TEXT NOT NULL, updated_at INTEGER NOT NULL);
      -- When each runtime's Studio was last in use, written by the Studio proxy at most every few
      -- minutes. A restart brings back only recently used sessions (lab/dev.py reset_studios). A
      -- table of its own, so an older release reading this catalog simply ignores it.
      CREATE TABLE IF NOT EXISTS studio_activity(
        runtime TEXT PRIMARY KEY, seen_at INTEGER NOT NULL);
      -- When each optional service of a runtime was last used (a Realtime socket, an Edge Functions call), written by the
      -- gateway at most once a minute (src/gateway/activity.ts). The Services page shows it. A new table moves
      -- CATALOG_SCHEMA_VERSION to 6, so the previous release refuses this catalog: the way back is the pre-upgrade snapshot.
      CREATE TABLE IF NOT EXISTS service_activity(
        runtime TEXT NOT NULL, service TEXT NOT NULL, last_at INTEGER NOT NULL, PRIMARY KEY(runtime,service));
      -- Installation wide settings of the optional services (the days a service may sit unused before it is reported, and
      -- later the On demand defaults and the kill switch), changed by installation operators only.
      CREATE TABLE IF NOT EXISTS installation_services(
        key TEXT PRIMARY KEY, value TEXT NOT NULL, actor TEXT NOT NULL, updated_at INTEGER NOT NULL);
      -- When the operator was last told that an optional service of a runtime sits unused: one notice per service at most
      -- every 14 days (src/control/service-hints.ts), whatever the outbox window.
      CREATE TABLE IF NOT EXISTS service_hints(
        runtime TEXT NOT NULL, service TEXT NOT NULL, notified_at INTEGER NOT NULL, PRIMARY KEY(runtime,service));
      -- The saved choice of an optional service: Off, On or On demand, and the quiet period before it sleeps. Whether the container runs now
      -- is the realtime_settings or functions_settings row; a runtime with no row here has the mode its settings row implies.
      CREATE TABLE IF NOT EXISTS service_modes(
        runtime TEXT NOT NULL, service TEXT NOT NULL CHECK(service IN ('realtime','functions')),
        mode TEXT NOT NULL CHECK(mode IN ('off','on','on_demand')), idle_minutes INTEGER,
        actor TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY(runtime,service));
      -- An operator's request for a host side action that the supervisor applies (lab/build_cache.py): one row per kind of action, replaced by the next request.
      CREATE TABLE IF NOT EXISTS host_actions(
        action TEXT PRIMARY KEY CHECK(action IN ('build_cache_clear')),
        state TEXT NOT NULL CHECK(state IN ('pending','running','done','failed')),
        actor TEXT NOT NULL, requested_at INTEGER NOT NULL, finished_at INTEGER, reclaimed_bytes INTEGER, failure TEXT);
      CREATE TABLE IF NOT EXISTS invitations(
        id TEXT PRIMARY KEY, organization TEXT NOT NULL REFERENCES organizations(id),
        email TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('owner','admin','viewer')),
        token_hash TEXT NOT NULL UNIQUE, inviter TEXT NOT NULL, created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL, used_at INTEGER, used_by TEXT, cancelled_at INTEGER);
      CREATE TABLE IF NOT EXISTS gateway_shares(
        runtime TEXT PRIMARY KEY REFERENCES provision_jobs(runtime),
        share INTEGER NOT NULL CHECK(share>=1), actor TEXT NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS auth_settings(
        runtime TEXT PRIMARY KEY REFERENCES provision_jobs(runtime),
        revision INTEGER NOT NULL CHECK(revision>0), applied INTEGER,
        state TEXT NOT NULL CHECK(state IN ('pending','applied','failed')),
        failure TEXT, actor TEXT NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS data_api_settings(
        runtime TEXT PRIMARY KEY REFERENCES provision_jobs(runtime),
        schemas TEXT NOT NULL, extra_search_path TEXT NOT NULL, max_rows INTEGER,
        applied_schemas TEXT, applied_extra_search_path TEXT, applied_max_rows INTEGER,
        served_schemas TEXT, served_extra_search_path TEXT, served_max_rows INTEGER, start_report TEXT,
        state TEXT NOT NULL CHECK(state IN ('pending','applied','failed')),
        failure TEXT, actor TEXT NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS realtime_settings(
        runtime TEXT PRIMARY KEY REFERENCES provision_jobs(runtime),
        desired TEXT NOT NULL CHECK(desired IN ('on','off')),
        state TEXT NOT NULL CHECK(state IN ('off','pending','on','failed')),
        failure TEXT, actor TEXT NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS scheduled_jobs(
        runtime TEXT PRIMARY KEY REFERENCES provision_jobs(runtime),
        desired TEXT NOT NULL CHECK(desired IN ('on','off')),
        state TEXT NOT NULL CHECK(state IN ('off','pending','on','failed')),
        failure TEXT, actor TEXT NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS functions_settings(
        runtime TEXT PRIMARY KEY REFERENCES provision_jobs(runtime),
        desired TEXT NOT NULL CHECK(desired IN ('on','off')),
        state TEXT NOT NULL CHECK(state IN ('off','pending','on','failed')),
        failure TEXT, actor TEXT NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS database_access(
        runtime TEXT PRIMARY KEY REFERENCES provision_jobs(runtime),
        desired TEXT NOT NULL CHECK(desired IN ('on','off')),
        state TEXT NOT NULL CHECK(state IN ('off','pending','on','failed')),
        failure TEXT, actor TEXT NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS database_external(
        runtime TEXT PRIMARY KEY REFERENCES provision_jobs(runtime),
        enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), actor TEXT NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS signing_keys(
        runtime TEXT PRIMARY KEY REFERENCES provision_jobs(runtime),
        desired TEXT NOT NULL CHECK(desired IN ('rotate')),
        state TEXT NOT NULL CHECK(state IN ('pending','done','failed')),
        failure TEXT, actor TEXT NOT NULL, updated_at INTEGER NOT NULL, rotated_at INTEGER);
      CREATE TABLE IF NOT EXISTS deleted_runtimes(
        runtime TEXT PRIMARY KEY, environment TEXT NOT NULL, project TEXT NOT NULL,
        organization TEXT NOT NULL, actor TEXT NOT NULL, at INTEGER NOT NULL,
        attempt INTEGER NOT NULL, claim TEXT, exit_code INTEGER, receipt_token TEXT, decision TEXT);
      CREATE TABLE IF NOT EXISTS environment_lifecycle(
        environment TEXT PRIMARY KEY REFERENCES environments(id), runtime TEXT NOT NULL UNIQUE,
        state TEXT NOT NULL CHECK(state IN ('active','deleting','deleted','restoring','purging','purged')),
        epoch INTEGER NOT NULL, deleted_at INTEGER, retain_until INTEGER, operation TEXT NOT NULL,
        failure TEXT, recovery_receipt TEXT, inventory TEXT, coverage TEXT, actor TEXT, management_epoch INTEGER);
      CREATE UNIQUE INDEX IF NOT EXISTS environment_lifecycle_operation ON environment_lifecycle(operation);
      CREATE TABLE IF NOT EXISTS lifecycle_authorizations(
        operation TEXT PRIMARY KEY, original_digest TEXT NOT NULL, current_digest TEXT NOT NULL, original_identity TEXT NOT NULL, current_identity TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS lifecycle_effects(
        operation TEXT NOT NULL, resource TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('pending','done')),
        outcome TEXT, reclaimed_bytes INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(operation,resource));
      CREATE TABLE IF NOT EXISTS audit_events(
        sequence INTEGER PRIMARY KEY AUTOINCREMENT, actor TEXT NOT NULL,
        action TEXT NOT NULL, subject TEXT NOT NULL, detail TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS notification_outbox(
        id TEXT PRIMARY KEY,
        at INTEGER NOT NULL,
        last_at INTEGER NOT NULL,
        window_until INTEGER NOT NULL,
        occurrences INTEGER NOT NULL DEFAULT 1,
        digest_sent INTEGER NOT NULL DEFAULT 0 CHECK(digest_sent IN (0,1)),
        kind TEXT NOT NULL,
        severity TEXT NOT NULL CHECK(severity IN ('info','warning','critical')),
        dedupe_key TEXT NOT NULL,
        organization TEXT,
        project TEXT,
        environment TEXT,
        runtime TEXT,
        actor TEXT NOT NULL,
        reason TEXT NOT NULL,
        detail TEXT NOT NULL,
        expires_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS notification_delivery(
        event TEXT NOT NULL REFERENCES notification_outbox(id),
        channel TEXT NOT NULL CHECK(channel IN ('email','webhook','telegram')),
        state TEXT NOT NULL CHECK(state IN ('pending','claimed','delivered','failed')),
        attempts INTEGER NOT NULL DEFAULT 0,
        claim TEXT,
        claim_at INTEGER,
        next_attempt_at INTEGER NOT NULL,
        last_error TEXT,
        delivered_at INTEGER,
        PRIMARY KEY(event,channel));
      CREATE INDEX IF NOT EXISTS notification_due
        ON notification_delivery(state,next_attempt_at);
      CREATE INDEX IF NOT EXISTS notification_windows
        ON notification_outbox(dedupe_key,window_until);
      -- The wake limit reads the last hour of one environment's wake requests (wakesInWindow).
      CREATE INDEX IF NOT EXISTS audit_events_action_subject ON audit_events(action,subject,at);
      CREATE INDEX IF NOT EXISTS projects_organization ON projects(organization);
      CREATE INDEX IF NOT EXISTS environments_project ON environments(project);
      CREATE INDEX IF NOT EXISTS memberships_actor ON memberships(actor);
      CREATE INDEX IF NOT EXISTS provision_jobs_state ON provision_jobs(state);
      CREATE INDEX IF NOT EXISTS notification_outbox_at ON notification_outbox(at);
      CREATE INDEX IF NOT EXISTS notification_outbox_expiry ON notification_outbox(expires_at);`);
    this.migrate();
    this.stRuntimeReady=this.guarded(this.db.prepare<{environment:string},[string]>("SELECT environment FROM provision_jobs WHERE runtime=? AND state='succeeded' AND NOT EXISTS (SELECT 1 FROM environment_lifecycle l WHERE l.runtime=provision_jobs.runtime AND l.state!='active')"));
    this.stRuntimeEpoch=this.guarded(this.db.prepare<{epoch:number},[string]>('SELECT epoch FROM environment_lifecycle WHERE runtime=?'));
    this.stRuntimeDeleted=this.guarded(this.db.prepare<unknown,[string,string]>(`SELECT 1 FROM deleted_runtimes WHERE runtime=? UNION ALL
      SELECT 1 FROM environment_lifecycle WHERE runtime=? AND state!='active'`));
    this.stRuntimeRouting=this.guarded(this.db.prepare<{revision:number;maintenance:number;placement:string|null},[string]>('SELECT revision,maintenance,placement FROM runtime_routing WHERE runtime=?'));
    this.stAdmission=this.guarded(this.db.prepare<{provision:string|null;lifecycle_state:string|null;epoch:number|null;deleted:string|null;revision:number|null;maintenance:number|null;placement:string|null},[string]>(`SELECT p.state provision,l.state lifecycle_state,l.epoch epoch,d.runtime deleted,r.revision revision,r.maintenance maintenance,r.placement placement
      FROM (SELECT ?1 runtime) x
      LEFT JOIN provision_jobs p ON p.runtime=x.runtime
      LEFT JOIN environment_lifecycle l ON l.runtime=x.runtime
      LEFT JOIN deleted_runtimes d ON d.runtime=x.runtime
      LEFT JOIN runtime_routing r ON r.runtime=x.runtime`));
    this.stGeneration=this.guarded(this.db.prepare<{provision:string|null;lifecycle_state:string|null;epoch:number|null},[string]>(`SELECT p.state provision,l.state lifecycle_state,l.epoch epoch
      FROM (SELECT ?1 runtime) x
      LEFT JOIN provision_jobs p ON p.runtime=x.runtime
      LEFT JOIN environment_lifecycle l ON l.runtime=x.runtime`));
  }
  /** Statement.get on a finalized statement returns the row it last read instead of failing
   * (measured on Bun 1.3.14; isFinalized stays false after Database.close() there too), so a
   * closed store would answer from memory. Wrap the held statements so a closed store throws
   * exactly what a fresh db.query() throws: every read must come from committed state or not
   * at all. */
  private guarded<Row,Params extends SQLQueryBindings[]>(statement:Statement<Row,Params>):Statement<Row,Params> {
    const get=statement.get.bind(statement) as (...params:Params)=>Row|undefined;
    const isClosed=()=>this.storeClosed||statement.isFinalized;
    (statement as {get:(...params:Params)=>Row|undefined}).get=(...params:Params)=>{
      if(isClosed())throw new RangeError('Cannot use a closed database');
      return get(...params);
    };
    return statement;
  }
  /** One ladder, one transaction, recorded in PRAGMA user_version. A catalog written by a
   * newer release is refused rather than read with rules it was not written for. */
  private migrate() {
    this.db.transaction(()=>{
      const version=this.db.query<{user_version:number},[]>('PRAGMA user_version').get()!.user_version;
      if(version>CATALOG_SCHEMA_VERSION)throw new Error('Catalog schema is newer than this release');
      // Archive metadata and its version are committed together. Legacy duplicate-name stores
      // stay at version 1 below; they may read this table but cannot write archives yet.
      if(version<10)this.db.exec(`CREATE TABLE IF NOT EXISTS project_archives(
        project TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        archived_at INTEGER NOT NULL, actor TEXT NOT NULL);`);
      if(!this.db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='project_archives'").get())
        throw new Error('Project archive migration unavailable');
      if(version<1) {
        const columns=this.db.query<{name:string},[]>('PRAGMA table_info(provision_jobs)').all();
        if(!columns.some(column=>column.name==='failure'))
          this.db.exec("ALTER TABLE provision_jobs ADD COLUMN failure TEXT CHECK(failure IS NULL OR failure IN ('capacity_exceeded','runtime_failed'))");
      }
      if(version<2) {
        // Project names become unique per organization. A catalog that already holds a
        // duplicate keeps working: the index waits at version 1 until the names differ, and
        // createProject and transferProject refuse new duplicates either way.
        const duplicate=this.db.query('SELECT 1 FROM projects GROUP BY organization,name HAVING count(*)>1 LIMIT 1').get();
        if(duplicate){this.db.exec('PRAGMA user_version=1');this.allowTelegramDeliveries();return;}
        this.db.exec('CREATE UNIQUE INDEX IF NOT EXISTS projects_organization_name ON projects(organization,name)');
      }
      // Version 5: the database_external table (external database access), created by the schema above.
      // Version 6: the service_activity table (when each optional service was last used), created by the schema above.
      // Version 7: installation_services (installation wide settings of the optional services) and service_hints (when an unused service was last reported), created by the schema above.
      // Version 8: service_modes (Off, On or On demand, and the quiet period, per environment and service), created by the schema above.
      // Version 9: host_actions (an operator's request for a host side action the supervisor applies: clearing Docker's build cache), created by the schema above.
      // Version 10: project_archives, created in this transaction before stamping its version.
      this.db.exec(`PRAGMA user_version=${CATALOG_SCHEMA_VERSION}`);
    }).immediate();
    this.allowTelegramDeliveries();
  }
  /** Version 3: deliveries may use the Telegram channel. SQLite cannot widen a CHECK, so an
   * older delivery table is rebuilt with its rows, in one transaction. Idempotent, and it also
   * runs for a catalog held at version 1 by a duplicate project name. */
  private allowTelegramDeliveries() {
    const table=this.db.query<{sql:string},[]>("SELECT sql FROM sqlite_master WHERE type='table' AND name='notification_delivery'").get();
    if(!table||table.sql.includes("'telegram'"))return;
    this.db.transaction(()=>{
      this.db.exec(`ALTER TABLE notification_delivery RENAME TO notification_delivery_v2;
        ${table.sql.replace("CHECK(channel IN ('email','webhook'))","CHECK(channel IN ('email','webhook','telegram'))")};
        INSERT INTO notification_delivery SELECT * FROM notification_delivery_v2;
        DROP TABLE notification_delivery_v2;
        CREATE INDEX IF NOT EXISTS notification_due ON notification_delivery(state,next_attempt_at);`);
    }).immediate();
  }
  /** One operator notice that an environment kept needing more than its share: written by the
   * gateway's pressure monitor after a run of saturated minutes. The outbox window keeps it to
   * one message per condition window. Unknown or unready runtimes are ignored. */
  environmentSaturated(runtime:string,detail:{minutes:number;refused:number;peak:number;guarantee:number}):string|undefined {
    return this.db.transaction(()=>{
      const job=this.db.query<ProvisionJob,[string]>('SELECT * FROM provision_jobs WHERE runtime=?').get(runtime);
      if(!job||!this.runtimeReady(runtime))return undefined;
      return this.notify('environment.saturated','warning','environment.saturated|'+job.environment,
        this.notificationScope(job.environment,job.organization,job.runtime),'system:gateway','environment_saturated',detail);
    }).immediate();
  }
  /** Counts the environments that hold or may take a runtime slot: queued, running or ready. */
  private requireEnvironmentCapacity() {
    const held=this.db.query<{n:number},[]>("SELECT count(*) n FROM provision_jobs j WHERE state IN ('queued','running','succeeded') AND NOT EXISTS (SELECT 1 FROM environment_lifecycle l WHERE l.runtime=j.runtime AND l.state='purged')").get()!.n;
    if(held>=ENVIRONMENT_LIMIT)throw new Error('Environment capacity reached');
  }
  schemaVersion():number {
    return this.db.query<{user_version:number},[]>('PRAGMA user_version').get()!.user_version;
  }
  private unusedProjectName(organization:string,name:string,except?:string) {
    const clash=this.db.query<{id:string},[string,string]>('SELECT id FROM projects WHERE organization=? AND name=?').get(organization,name);
    if(clash&&clash.id!==except)throw new Error('Name already used');
  }
  private name(value:string) {
    if(typeof value!=='string'||!value.trim()||value.length>100||/[\x00-\x1f]/.test(value))
      throw new Error('Invalid name');
    return value.trim();
  }
  private actor(value:string) {
    requireCurrentManagement();
    if(typeof value!=='string'||!value||value.length>200||/[\x00-\x20]/.test(value))
      throw new Error('Invalid actor');
    return value;
  }
  private require(actor:string,organization:string,roles:MembershipRole[]):MembershipRole {
    this.actor(actor);
    const membership=this.db.query<{role:MembershipRole},[string,string]>(
      'SELECT role FROM memberships WHERE organization=? AND actor=?').get(organization,actor);
    if(!membership||!roles.includes(membership.role)) throw new Error('Forbidden');
    return membership.role;
  }
  private project(actor:string,id:string,roles:MembershipRole[],includeArchived=false):Project {
    const project=this.db.query<Project,[string,number]>(`SELECT p.* FROM projects p WHERE p.id=?
      AND (?=1 OR NOT EXISTS (SELECT 1 FROM project_archives a WHERE a.project=p.id))`).get(id,includeArchived?1:0);
    if(!project) throw new Error('Forbidden');
    this.require(actor,project.organization,roles);
    return project;
  }
  /** An unknown environment answers Forbidden, exactly like one outside the actor's roles. */
  private environmentProject(actor:string,environment:string,roles:MembershipRole[]):Project {
    const env=this.db.query<Environment,[string]>('SELECT * FROM environments WHERE id=?').get(environment);
    if(!env||this.db.query("SELECT 1 FROM environment_lifecycle WHERE environment=? AND state!='active'").get(environment)) throw new Error('Forbidden');
    return this.project(actor,env.project,roles);
  }
  private job(environment:string):ProvisionJob|null {
    return this.db.query<ProvisionJob,[string]>('SELECT * FROM provision_jobs WHERE environment=?').get(environment);
  }
  private record(actor:string,action:string,subject:string,detail:object) {
    this.db.query('INSERT INTO audit_events(actor,action,subject,detail,at) VALUES (?,?,?,?,?)')
      .run(actor,action,subject,JSON.stringify(detail),Date.now());
  }
  /** Enqueue one operator event in the caller's transaction. No I/O, no network, no lock:
   * it issues local SQLite statements exactly like record(), which is why the outbox row
   * commits with the state change that produced it and can never outlive it. Detail keys
   * are closed per kind and every value is scanned for credential shapes, so a caller
   * cannot pass a secret into a message by adding a field. */
  private notify(kind:NotificationKind,severity:NotificationSeverity,dedupeKey:string,subject:NotificationSubject,
    actor:string,reason:NotificationReason,detail:NotificationDetail):string {
    if(!NOTIFICATION_DETAIL_KEYS[kind])throw new Error('Invalid notification kind');
    if(!['info','warning','critical'].includes(severity))throw new Error('Invalid notification severity');
    if(!NOTIFICATION_REASONS.includes(reason))throw new Error('Invalid notification reason');
    this.actor(actor);
    const key=this.notificationText('dedupe_key',dedupeKey,200);
    const allowed=NOTIFICATION_DETAIL_KEYS[kind];
    const payload:NotificationDetail={};
    for(const [field,value] of Object.entries(detail)) {
      if(!allowed.includes(field))throw new Error('Unexpected notification detail field');
      if(typeof value==='number') {
        if(!Number.isFinite(value))throw new Error('Invalid notification detail value');
        payload[field]=value;continue;
      }
      if(typeof value==='boolean') {payload[field]=value;continue;}
      if(typeof value!=='string')throw new Error('Invalid notification detail value');
      payload[field]=this.notificationText(field,value,200);
    }
    for(const field of allowed)
      if(!(field in payload))throw new Error('Missing notification detail field');
    const organization=this.notificationSubject('organization',subject.organization);
    const project=this.notificationSubject('project',subject.project);
    const environment=this.notificationSubject('environment',subject.environment);
    const runtime=this.notificationSubject('runtime',subject.runtime);
    if(runtime!==null&&!new RegExp('^'+NOTIFICATION_SUBJECT_PREFIX+'[a-f0-9]{24}$').test(runtime))
      throw new Error('Invalid notification subject');
    const serialized=JSON.stringify(payload);
    if(credentialShape(key)||credentialShape(serialized)||[organization,project,environment,runtime]
        .some(value=>value!==null&&credentialShape(value)))
      // Fail closed at the enqueue, in the caller's transaction, before any row exists.
      throw new Error('Notification content refused');
    // The detail reached this point only from the closed key set, so it carries no free text.
    for(const field of allowed) {
      if(field.endsWith('_secret')||field.endsWith('_password')||field.endsWith('_token'))
        throw new Error('Notification content refused');
    }
    const now=Date.now();
    const open=this.db.query<{id:string},[string,number]>(
      'SELECT id FROM notification_outbox WHERE dedupe_key=? AND window_until>? ORDER BY at DESC LIMIT 1').get(key,now);
    if(open) {
      // Suppression is durable: the window lives in the catalog, not in a process.
      this.db.query('UPDATE notification_outbox SET occurrences=occurrences+1,last_at=? WHERE id=?').run(now,open.id);
      return open.id;
    }
    const id=randomUUID();
    this.db.query(`INSERT INTO notification_outbox(id,at,last_at,window_until,occurrences,digest_sent,kind,severity,
      dedupe_key,organization,project,environment,runtime,actor,reason,detail,expires_at) VALUES (?,?,?,?,1,0,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id,now,now,now+NOTIFICATION_WINDOW_SECONDS[severity]*1000,kind,severity,key,organization,project,
        environment,runtime,actor,reason,serialized,now+NOTIFICATION_RETENTION_MS);
    for(const channel of this.channels)
      this.db.query("INSERT INTO notification_delivery(event,channel,state,attempts,next_attempt_at) VALUES (?,?,'pending',0,?)")
        .run(id,channel,now);
    return id;
  }
  private notificationText(field:string,value:string,maxLength:number):string {
    if(typeof value!=='string'||!value||value.length>maxLength||/[\x00-\x1f]/.test(value))
      throw new Error('Invalid notification text: '+field);
    return value;
  }
  private notificationSubject(field:string,value:string|undefined):string|null {
    if(value===undefined)return null;
    return this.notificationText(field,value,64);
  }
  /** Catalog identifiers only. No application data, no recipient, no secret can enter here. */
  private notificationScope(environment:string,organization:string,runtime:string):NotificationSubject {
    const project=this.db.query<{id:string},[string]>('SELECT project id FROM environments WHERE id=?').get(environment);
    const subject:NotificationSubject={organization,environment,runtime};
    if(project)subject.project=project.id;
    return subject;
  }
  /** Trusted operator entry point, never an unauthenticated HTTP endpoint. */
  createOrganization(owner:string,name:string):string {
    this.actor(owner); const title=this.name(name),id=randomUUID();
    return this.db.transaction(()=>{
      this.db.query('INSERT INTO organizations VALUES (?,?)').run(id,title);
      this.db.query('INSERT INTO memberships VALUES (?,?,?)').run(id,owner,'owner');
      this.record(owner,'organization.created',id,{});return id;
    }).immediate();
  }
  installationBootstrap():{operation:string;actor:string;organization:string}|null {
    return this.db.query<{operation:string;actor:string;organization:string},[]>(
      'SELECT operation,actor,organization FROM installation_bootstrap WHERE singleton=1').get();
  }
  initializeInstallation(operation:string,owner:string,name:string):string {
    this.actor(owner);this.actor(operation);const title=this.name(name);
    return this.db.transaction(()=>{
      const existing=this.installationBootstrap();
      if(existing) {
        if(existing.operation!==operation||existing.actor!==owner)throw new Error('Installation already initialized');
        // Retry must not resurrect revoked authority.
        this.require(owner,existing.organization,['owner']);
        return existing.organization;
      }
      const id=randomUUID();
      this.db.query('INSERT INTO organizations VALUES (?,?)').run(id,title);
      this.db.query('INSERT INTO memberships VALUES (?,?,?)').run(id,owner,'owner');
      this.db.query('INSERT INTO installation_bootstrap VALUES (1,?,?,?)').run(operation,owner,id);
      this.record(owner,'installation.initialized',id,{});return id;
    }).immediate();
  }
  /** Serialize the trusted final response renderer with membership and ownership writes. */
  withManagementPublication(operation:()=>Response):Response {
    return this.db.transaction(()=>{
      requireCurrentManagement();const response=operation();
      if(!(response instanceof Response))throw new Error('Invalid publication response');
      requireCurrentManagement();return response;
    }).immediate();
  }

  /** Owners and admins of the organization created at bootstrap run the installation: they
   * may create organizations. Without a recorded bootstrap nobody may, through the API. */
  installationOperator(actor:string):boolean {
    this.actor(actor);
    return !!this.db.query<{role:string},[string]>(`SELECT m.role role FROM installation_bootstrap b
      JOIN memberships m ON m.organization=b.organization WHERE b.singleton=1 AND m.actor=? AND m.role IN ('owner','admin')`).get(actor);
  }
  /** Installation owners change policy; policy changes end every console and Studio session. */
  setManagementMfaPolicy(actor:string,required:boolean,authorize?:()=>boolean):void {
    this.db.transaction(()=>{
      this.assertManagementRecoveryOwner(actor);
      if(authorize&&!authorize())throw new Error('Forbidden');
      if(this.managementSecurity.policy().mfa_required===required)return;
      this.managementSecurity.setPolicy(required);
      const actors=this.db.query<{actor:string},[]>(`SELECT actor FROM memberships UNION SELECT actor FROM management_mfa_epoch
        UNION SELECT actor FROM management_mfa_grant UNION SELECT actor FROM management_password_grant`).all();
      for(const entry of actors)this.managementSecurity.revoke(entry.actor);
      this.record(actor,'management.mfa.policy_changed',actor,{mfa_required:required});
    }).immediate();
  }
  /** Native factor operations record identifiers and outcomes, never factor secrets or codes. */
  recordManagementFactor(actor:string,action:'enrolled'|'verified'|'removal_requested'|'removed'|'removal_failed',factor:string) {
    this.actor(actor);
    if(!/^[a-f0-9-]{36}$/i.test(factor))throw new Error('Invalid factor');
    this.record(actor,'management.mfa.'+action,actor,{factor});
  }
  /** The authorization grant and its audit event commit together. */
  grantManagementMfa(actor:string,session:string,factor:string,verified:number,expires:number,epoch:number,firstEnrollment=false):boolean {
    return this.db.transaction(()=>{
      let hostRecovery=false;
      if(this.managementSecurity.recovering(actor)){
        const pending=this.db.query<{receipt:string},[string,string]>("SELECT receipt FROM management_mfa_recovery WHERE actor=? AND target=? AND state='requested'")
          .get('system:host:sole-owner:'+factor,actor);
        if(!pending||this.managementSecurity.epoch(actor)!==epoch)return false;
        this.assertSoleManagementOwner(actor);hostRecovery=true;
        this.db.query("UPDATE management_mfa_recovery SET state='completed',finished=? WHERE receipt=?").run(Date.now(),pending.receipt);
        this.record('system:host','management.mfa.sole_owner_completed',actor,{factor,receipt:pending.receipt,mode:'sole_owner'});
      }
      if(firstEnrollment){if(this.managementSecurity.epoch(actor)!==epoch)return false;this.managementSecurity.promote(actor);epoch++;}
      if(!this.managementSecurity.grant(actor,session,factor,verified,expires,epoch)){
        if(hostRecovery)throw new Error('Host recovery admission rejected');
        return false;
      }
      this.recordManagementFactor(actor,'verified',factor);return true;
    }).immediate();
  }
  /** Logout ends management access in all sessions even when native logout fails. */
  revokeManagementLogout(actor:string,outcome:'requested'|'succeeded'|'failed',scope:'global'|'local'|'others') {
    this.actor(actor);
    if(!['requested','succeeded','failed'].includes(outcome)||!['global','local','others'].includes(scope))throw new Error('Invalid logout');
    this.db.transaction(()=>{
      this.managementSecurity.endSessions(actor);
      this.record(actor,'management.mfa.logout_'+outcome,actor,{scope});
    }).immediate();
  }
  /** An installation owner changed an operator notification channel. The record names the
   * channel and what changed, never a token or a chat. */
  recordNotificationChannel(actor:string,channel:'telegram',action:'connected'|'linked'|'tested'|'disconnected'):void {
    this.db.transaction(()=>{
      this.assertManagementRecoveryOwner(actor);
      this.record(actor,`notifications.${channel}.${action}`,channel,{});
    }).immediate();
  }
  /** Settle as failed (`channel_disabled`) every pending delivery on `channel` of an event
   * recorded before `before`. Claimed rows are left to the drain that holds them. */
  discardNotificationBacklog(channel:'telegram',before:number):number {
    return this.db.query(`UPDATE notification_delivery SET state='failed',last_error='channel_disabled'
      WHERE channel=? AND state='pending' AND event IN (SELECT id FROM notification_outbox WHERE at<?)`).run(channel,before).changes;
  }
  /** An access token made or revoked (src/control/access-tokens.ts). The subject is the token's
   * organization or project, so that organization's audit log shows it; a token for everything is
   * recorded against its owner. The token itself is never in it. */
  recordAccessToken(actor:string,action:'access_token.created'|'access_token.revoked',subject:string,detail:Record<string,string|boolean|number>):void {
    this.actor(actor);
    this.record(actor,action,subject,detail);
  }
  /** SQL that could change an environment, run by an agent through the Supabase-compatible API:
   * the access token, and the migration name or a digest of the query, never the query itself. */
  recordAgentSql(actor:string,environment:string,action:'database.agent_query'|'database.agent_migration',detail:Record<string,string>):void {
    this.environmentProject(actor,environment,['owner','admin']);
    this.record(actor,action,environment,detail);
  }
  /** Attribute an admitted administrative attempt to its token without saving request data. */
  recordAgentOperation(actor:string,organization:string,subject:string,token:string,operation:string):void {
    this.require(actor,organization,['owner','admin']);
    if(!/^[a-f0-9-]{36}$/.test(token)||!(/^[a-z][a-z0-9_.]{1,100}$/).test(operation))throw new Error('Invalid agent operation');
    if(subject!==organization&&!this.db.query(`SELECT 1 FROM projects p LEFT JOIN environments e ON e.project=p.id
      WHERE p.organization=? AND (p.id=? OR e.id=?) LIMIT 1`).get(organization,subject,subject))throw new Error('Forbidden');
    this.record(actor,'agent.operation_requested',subject,{token,operation});
  }
  /** A management account's password was set from the server's shell (lab/operator-password.ts). */
  recordOperatorPasswordReset(target:string):void {
    this.record('system:host','management.password_reset',target,{});
  }
  assertManagementRecoveryOwner(actor:string):void {
    const bootstrap=this.db.query<{organization:string},[]>('SELECT organization FROM installation_bootstrap WHERE singleton=1').get();
    if(!bootstrap)throw new Error('Forbidden');
    this.require(actor,bootstrap.organization,['owner']);
  }
  /** Trusted host recovery is separate from the two-person operator recovery path. */
  assertSoleManagementOwner(target:string):void {
    const bootstrap=this.installationBootstrap();
    if(!bootstrap)throw new Error('Sole installation owner required');
    const owners=this.db.query<{actor:string},[string]>("SELECT actor FROM memberships WHERE organization=? AND role='owner'").all(bootstrap.organization);
    if(owners.length!==1||owners[0]!.actor!==target)throw new Error('Sole installation owner required');
  }
  /** Only the root-local command calls this. No HTTP handler admits host recovery. */
  beginSoleOwnerRecovery(target:string,factor:string,reason:'lost_factor'|'compromised_factor',receipt:string,resume=false):void {
    if(![target,factor,receipt].every(value=>/^[a-f0-9-]{36}$/.test(value))||!['lost_factor','compromised_factor'].includes(reason))throw new Error('Invalid recovery');
    this.db.transaction(()=>{
      this.assertSoleManagementOwner(target);
      const prior=this.db.query<{state:string;actor:string;target:string},[string]>('SELECT state,actor,target FROM management_mfa_recovery WHERE receipt=?').get(receipt);
      if(resume){
        if(this.db.query("SELECT 1 FROM management_mfa_recovery WHERE target=? AND receipt!=? AND (actor='system:host:sole-owner' OR actor LIKE 'system:host:sole-owner:%') AND state IN ('requested','failed')").get(target,receipt))throw new Error('Another recovery is pending');
        if(!prior||!/^system:host:sole-owner(?::[a-f0-9-]{36})?$/.test(prior.actor)||prior.target!==target)throw new Error('Invalid recovery receipt');
        const audit=this.db.query<{detail:string},[string,string]>("SELECT detail FROM audit_events WHERE actor='system:host' AND action='management.mfa.sole_owner_requested' AND subject=? AND json_extract(detail,'$.receipt')=?").get(target,receipt);
        if(!audit||JSON.parse(audit.detail).factor!==factor||JSON.parse(audit.detail).reason!==reason)throw new Error('Invalid recovery receipt');
        this.db.query("UPDATE management_mfa_recovery SET actor='system:host:sole-owner',state='requested',finished=NULL WHERE receipt=?").run(receipt);
      }else{
        if(prior||this.managementSecurity.recovering(target))throw new Error('Recovery receipt required');
        this.db.query("INSERT INTO management_mfa_recovery(receipt,actor,target,state,started) VALUES (?,'system:host:sole-owner',?,'requested',?)").run(receipt,target,Date.now());
        this.record('system:host','management.mfa.sole_owner_requested',target,{factor,reason,receipt,mode:'sole_owner'});
      }
      this.managementSecurity.revoke(target);
    }).immediate();
  }
  /** Arm only the natively reread replacement. The existing proxy must verify it to finish. */
  prepareSoleOwnerRecovery(target:string,factor:string,receipt:string):void {
    if(!/^[a-f0-9-]{36}$/.test(factor))throw new Error('Invalid factor');
    this.db.transaction(()=>{
      this.assertSoleManagementOwner(target);
      const changed=this.db.query("UPDATE management_mfa_recovery SET actor=? WHERE receipt=? AND actor='system:host:sole-owner' AND target=? AND state='requested'")
        .run('system:host:sole-owner:'+factor,receipt,target);
      if(changed.changes!==1)throw new Error('Invalid recovery receipt');
      this.record('system:host','management.mfa.sole_owner_ready',target,{factor,receipt,mode:'sole_owner'});
    }).immediate();
  }
  finishSoleOwnerRecovery(target:string,factor:string,receipt:string,outcome:'failed'):void {
    this.db.transaction(()=>{
      const row=this.db.query("SELECT 1 FROM management_mfa_recovery WHERE receipt=? AND (actor='system:host:sole-owner' OR actor LIKE 'system:host:sole-owner:%') AND target=? AND (state IN ('requested','failed') OR (?='failed' AND state='completed'))").get(receipt,target,outcome);
      if(!row)throw new Error('Invalid recovery receipt');
      this.managementSecurity.revoke(target);
      this.db.query('UPDATE management_mfa_recovery SET state=?,finished=? WHERE receipt=?').run(outcome,Date.now(),receipt);
      this.record('system:host','management.mfa.sole_owner_'+outcome,target,{factor,receipt,mode:'sole_owner'});
    }).immediate();
  }
  /** Private host recovery must have an installation owner and a separately verified MFA session. */
  revokeManagementMfa(actor:string,target:string,reason:'lost_factor'|'compromised_factor'):string {
    this.assertManagementRecoveryOwner(actor);
    if(!/^[a-f0-9-]{36}$/i.test(target)||!['lost_factor','compromised_factor'].includes(reason))throw new Error('Invalid recovery');
    return this.db.transaction(()=>{
      this.assertManagementRecoveryOwner(actor);
      const receipt=randomUUID();
      this.managementSecurity.revoke(target);
      this.db.query('INSERT INTO management_mfa_recovery(receipt,actor,target,state,started) VALUES (?,?,?,\'requested\',?)').run(receipt,actor,target,Date.now());
      this.record(actor,'management.mfa.recovery_requested',target,{reason,receipt});return receipt;
    }).immediate();
  }
  /** A matching pending receipt permits audit completion even if the initiating owner was demoted. */
  finishManagementMfaRecovery(actor:string,target:string,outcome:'completed'|'failed',receipt:string) {
    if(!/^[a-f0-9-]{36}$/i.test(target)||!['completed','failed'].includes(outcome)||typeof receipt!=='string'||!/^[a-f0-9-]{36}$/i.test(receipt))throw new Error('Invalid recovery');
    this.db.transaction(()=>{
      const pending=this.db.query('SELECT 1 FROM management_mfa_recovery WHERE receipt=? AND actor=? AND target=? AND state=\'requested\'').get(receipt,actor,target);
      if(!pending)throw new Error('Invalid recovery receipt');
      this.managementSecurity.revoke(target);
      this.db.query('UPDATE management_mfa_recovery SET state=?,finished=? WHERE receipt=?').run(outcome,Date.now(),receipt);
      this.record(actor,'management.mfa.recovery_'+outcome,target,{receipt});
    }).immediate();
  }
  /** Installation owners can inspect security history without exposing it to tenant members. */
  managementSecurityAudit(actor:string,limit=100):{sequence:number;actor:string;action:string;subject:string;detail:Record<string,string>;at:number}[] {
    const bootstrap=this.db.query<{organization:string},[]>('SELECT organization FROM installation_bootstrap WHERE singleton=1').get();
    if(!bootstrap)throw new Error('Forbidden');
    this.require(actor,bootstrap.organization,['owner']);
    if(!Number.isSafeInteger(limit)||limit<1||limit>500)throw new Error('Invalid limit');
    return this.db.query<{sequence:number;actor:string;action:string;subject:string;detail:string;at:number},[number]>(
      "SELECT sequence,actor,action,subject,detail,at FROM audit_events WHERE action LIKE 'management.mfa.%' ORDER BY sequence DESC LIMIT ?")
      .all(limit).map(event=>({...event,detail:JSON.parse(event.detail)}));
  }
  /** What happened in one organization, newest first, for its owners and admins. An event is
   * shown when its subject belongs to the organization now: the organization itself, one of its
   * projects, or an environment or runtime of those projects. A project moved in from another
   * client shows only what happened since it arrived, so no client reads another's history.
   * Detail keeps numbers, booleans and short names (roles, phases, failures); identifiers of
   * other organizations never pass. */
  auditEvents(actor:string,organization:string,limit=100):AuditEvent[] {
    this.require(actor,organization,['owner','admin']);
    if(!Number.isSafeInteger(limit)||limit<1||limit>500)throw new Error('Invalid limit');
    const projects=this.db.query<{id:string;name:string},[string]>('SELECT id,name FROM projects WHERE organization=?').all(organization);
    const environments=this.db.query<{id:string;name:string;project:string;runtime:string|null},[string]>(`SELECT e.id id,e.name name,
      e.project project,j.runtime runtime FROM environments e JOIN projects p ON p.id=e.project LEFT JOIN provision_jobs j ON j.environment=e.id
      WHERE p.organization=?`).all(organization);
    const since=new Map<string,number>();
    for(const project of projects){
      const arrivals=this.db.query<{sequence:number;detail:string},[string]>(
        "SELECT sequence,detail FROM audit_events WHERE action='project.ownership_changed' AND subject=? ORDER BY sequence DESC").all(project.id);
      const arrived=arrivals.find(row=>{try{return JSON.parse(row.detail).to===organization;}catch{return false;}});
      since.set(project.id,arrived?.sequence??0);
    }
    const subjects=new Map<string,{kind:AuditEvent['kind'];name:string;project?:string}>([[organization,{kind:'organization',name:''}]]);
    for(const project of projects)subjects.set(project.id,{kind:'project',name:project.name,project:project.id});
    for(const environment of environments){
      const project=projects.find(item=>item.id===environment.project)!;
      const entry={kind:'environment' as const,name:project.name+' / '+environment.name,project:project.id};
      subjects.set(environment.id,entry);if(environment.runtime)subjects.set(environment.runtime,entry);
    }
    const ids=[...subjects.keys()];
    const rows=this.db.query<{sequence:number;actor:string;action:string;subject:string;detail:string;at:number},string[]>(
      `SELECT sequence,actor,action,subject,detail,at FROM audit_events WHERE subject IN (${ids.map(()=>'?').join(',')})
       ORDER BY sequence DESC LIMIT 2000`).all(...ids);
    const out:AuditEvent[]=[];
    for(const row of rows){
      const subject=subjects.get(row.subject)!;
      if(subject.project&&row.sequence<(since.get(subject.project)??0))continue;
      let raw:Record<string,unknown>={};try{raw=JSON.parse(row.detail);}catch{}
      const detail:Record<string,string|number|boolean>={};
      for(const [key,value] of Object.entries(raw)){
        if(row.action==='project.ownership_changed')continue;
        if(typeof value==='number'||typeof value==='boolean')detail[key]=value;
        else if(typeof value==='string'&&(/^[a-z_]{1,40}$/.test(value)||(key==='target'&&value.length<=200)||
          // An access token or API key by its id, a query by its digest, a migration by its version.
          ((key==='token'||key==='key'||key==='provider')&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value))||
          (key==='query'&&/^[0-9a-f]{16}$/.test(value))||(key==='version'&&/^[0-9]{14}$/.test(value))||
          (row.action==='agent.operation_requested'&&key==='operation'&&/^[a-z][a-z0-9_.]{1,100}$/.test(value))||
          // The platform key names a sign-in save changed (values are never recorded).
          (row.action==='sign_in.saved'&&key==='changed'&&/^[A-Z0-9_,]{1,2000}$/.test(value))||
          (row.action==='database.agent_migration'&&key==='name'&&/^[A-Za-z0-9_.-]{1,100}$/.test(value))))detail[key]=value;
      }
      const member=row.actor.startsWith('system')||!!this.db.query('SELECT 1 FROM memberships WHERE organization=? AND actor=?').get(organization,row.actor);
      out.push({at:row.at,actor:member?row.actor:'outside',action:row.action,kind:subject.kind,subject:subject.name,detail});
      if(out.length>=limit)break;
    }
    return out;
  }
  /** An owner changes an existing member's role or removes them. Adding someone new waits for
   * invitations, so an unknown member is refused here. The last owner cannot be demoted or removed
   * (setMember), and access ends at once: every management and Studio request re-checks membership. */
  changeMember(actor:string,organization:string,target:string,role:MembershipRole|null) {
    this.actor(target);
    return this.db.transaction(()=>{
      this.require(actor,organization,['owner']);
      const current=this.db.query<{role:string},[string,string]>('SELECT role FROM memberships WHERE organization=? AND actor=?').get(organization,target);
      if(!current)throw new Error('Unknown member');
      this.setMember(actor,organization,target,role);
      // Invitations carry their inviter's authority. When that authority drops, what they
      // issued goes with it, so nobody returns through a link they made before.
      const rank={owner:0,admin:1,viewer:2} as const;
      if(role===null||rank[role]>rank[current.role as MembershipRole])
        this.db.query('UPDATE invitations SET cancelled_at=? WHERE organization=? AND inviter=? AND used_at IS NULL AND cancelled_at IS NULL')
          .run(Date.now(),organization,target);
      return this.listMembers(actor,organization);
    }).immediate();
  }
  /** An invitation to one organization for one email and role (docs/engineering/INVITATIONS.md).
   * Owners invite any role; admins invite admins and viewers. The token is returned once and only
   * its SHA-256 is kept. */
  createInvitation(actor:string,organization:string,email:string,role:MembershipRole):{id:string;token:string;expires_at:number} {
    const address=invitationEmail(email);
    if(!['owner','admin','viewer'].includes(role))throw new Error('Invalid role');
    return this.db.transaction(()=>{
      const own=this.require(actor,organization,['owner','admin']);
      if(role==='owner'&&own!=='owner')throw new Error('Forbidden');
      // Members of the bootstrap organization are installation operators, so only its owners
      // bring anyone into it.
      if(own!=='owner'&&this.installationBootstrap()?.organization===organization)throw new Error('Forbidden');
      const id=randomUUID(),token=randomBytes(32).toString('base64url'),now=Date.now(),expires_at=now+INVITATION_TTL_MS;
      this.db.query(`INSERT INTO invitations(id,organization,email,role,token_hash,inviter,created_at,expires_at)
        VALUES (?,?,?,?,?,?,?,?)`).run(id,organization,address,role,tokenHash(token),actor,now,expires_at);
      this.record(actor,'invitation.created',organization,{role});
      return {id,token,expires_at};
    }).immediate();
  }
  /** Pending invitations, never their tokens. Owners and admins. */
  listInvitations(actor:string,organization:string):{id:string;email:string;role:MembershipRole;inviter:string;expires_at:number}[] {
    this.require(actor,organization,['owner','admin']);
    return this.db.query<{id:string;email:string;role:MembershipRole;inviter:string;expires_at:number},[string,number]>(
      `SELECT id,email,role,inviter,expires_at FROM invitations WHERE organization=? AND used_at IS NULL AND cancelled_at IS NULL
       AND expires_at>? ORDER BY created_at DESC`).all(organization,Date.now());
  }
  cancelInvitation(actor:string,organization:string,id:string) {
    return this.db.transaction(()=>{
      this.require(actor,organization,['owner','admin']);
      const result=this.db.query(`UPDATE invitations SET cancelled_at=? WHERE id=? AND organization=? AND used_at IS NULL
        AND cancelled_at IS NULL`).run(Date.now(),id,organization);
      if(result.changes!==1)throw new Error('Unknown invitation');
      this.record(actor,'invitation.cancelled',organization,{});
    }).immediate();
  }
  /** The pending invitation a token names, or undefined for any token that is unknown, used,
   * cancelled or expired; the caller answers all of those the same way. No authentication. */
  invitationFor(token:string):{id:string;organization:string;email:string;role:MembershipRole}|undefined {
    if(typeof token!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(token))return undefined;
    return this.db.query<{id:string;organization:string;email:string;role:MembershipRole},[string,number]>(
      `SELECT id,organization,email,role FROM invitations WHERE token_hash=? AND used_at IS NULL AND cancelled_at IS NULL
       AND expires_at>?`).get(tokenHash(token),Date.now())??undefined;
  }
  /** What a pending invitation offers, for the confirmation the console shows before joining. */
  invitationPreview(id:string):{organization:string;role:MembershipRole}|undefined {
    return this.db.query<{organization:string;role:MembershipRole},[string]>(
      'SELECT o.name organization,i.role role FROM invitations i JOIN organizations o ON o.id=i.organization WHERE i.id=?').get(id)??undefined;
  }
  /** Adds the membership and marks the invitation used, once. An existing member keeps the
   * higher of the two roles. */
  acceptInvitation(id:string,actor:string):{organization:string;role:MembershipRole} {
    this.actor(actor);
    return this.db.transaction(()=>{
      const row=this.db.query<{organization:string;role:MembershipRole;inviter:string},[string,number]>(
        `SELECT organization,role,inviter FROM invitations WHERE id=? AND used_at IS NULL AND cancelled_at IS NULL AND expires_at>?`).get(id,Date.now());
      if(!row)throw new Error('Invalid invitation');
      // The inviter must still be able to grant this role now, not only when they invited.
      const inviter=this.db.query<{role:MembershipRole},[string,string]>('SELECT role FROM memberships WHERE organization=? AND actor=?').get(row.organization,row.inviter);
      if(!inviter||inviter.role==='viewer'||(row.role==='owner'&&inviter.role!=='owner'))throw new Error('Invalid invitation');
      const rank={owner:0,admin:1,viewer:2} as const;
      const current=this.db.query<{role:MembershipRole},[string,string]>('SELECT role FROM memberships WHERE organization=? AND actor=?').get(row.organization,actor);
      const role=current&&rank[current.role]<rank[row.role]?current.role:row.role;
      this.db.query(`INSERT INTO memberships VALUES (?,?,?) ON CONFLICT(organization,actor) DO UPDATE SET role=excluded.role`).run(row.organization,actor,role);
      this.db.query('UPDATE invitations SET used_at=?,used_by=? WHERE id=?').run(Date.now(),actor,id);
      this.record(actor,'invitation.accepted',row.organization,{role});
      if(role==='owner'&&current?.role!=='owner')
        this.notify('membership.owner_changed','critical','membership.owner_changed|'+row.organization+'|'+actor,
          {organization:row.organization},actor,'owner_changed',{target:actor,role});
      return {organization:row.organization,role};
    }).immediate();
  }
  /** Owners and admins may see who else can act in their organization. */
  listMembers(actor:string,organization:string):{actor:string;role:MembershipRole}[] {
    this.require(actor,organization,['owner','admin']);
    return this.db.query<{actor:string;role:MembershipRole},[string]>(
      "SELECT actor,role FROM memberships WHERE organization=? ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END,actor").all(organization);
  }
  listOrganizations(actor:string):{id:string;name:string;role:MembershipRole}[] {
    this.actor(actor);
    return this.db.query<{id:string;name:string;role:MembershipRole},[string]>(
      'SELECT o.id,o.name,m.role FROM organizations o JOIN memberships m ON m.organization=o.id WHERE m.actor=? ORDER BY o.id').all(actor);
  }
  setMember(actor:string,organization:string,target:string,role:MembershipRole|null) {
    this.actor(target);
    if(role!==null&&!['owner','admin','viewer'].includes(role)) throw new Error('Invalid role');
    this.db.transaction(()=>{
      this.require(actor,organization,['owner']);
      const previous=this.db.query<{role:MembershipRole},[string,string]>(
        'SELECT role FROM memberships WHERE organization=? AND actor=?').get(organization,target);
      if(previous?.role==='owner'&&role!=='owner') {
        const count=this.db.query<{n:number},[string]>(
          "SELECT count(*) n FROM memberships WHERE organization=? AND role='owner'").get(organization);
        if(!count||count.n<=1) throw new Error('Last owner cannot be removed');
      }
      if(role===null) this.db.query('DELETE FROM memberships WHERE organization=? AND actor=?').run(organization,target);
      else this.db.query(`INSERT INTO memberships VALUES (?,?,?)
        ON CONFLICT(organization,actor) DO UPDATE SET role=excluded.role`).run(organization,target,role);
      this.record(actor,'membership.changed',organization,{target,role});
      // Only the changes that alter who can do what: an owner demoted, removed or added.
      if(previous?.role==='owner'||role==='owner')
        this.notify('membership.owner_changed','critical','membership.owner_changed|'+organization+'|'+target,
          {organization},actor,'owner_changed',{target,role:role??'removed'});
    }).immediate();
  }
  createProject(actor:string,organization:string,name:string):string {
    const title=this.name(name),id=randomUUID();
    return this.db.transaction(()=>{
      this.require(actor,organization,['owner','admin']);
      this.unusedProjectName(organization,title);
      this.db.query('INSERT INTO projects VALUES (?,?,?)').run(id,organization,title);
      this.record(actor,'project.created',id,{organization});return id;
    }).immediate();
  }
  /** Public creation commits project, production and provisioning intent together. */
  createProjectWithProduction(actor:string,organization:string,name:string):{id:string;environment:string} {
    return this.db.transaction(()=>{
      const id=this.createProject(actor,organization,name);
      return {id,environment:this.createEnvironment(actor,id,'production')};
    }).immediate();
  }
  createEnvironment(actor:string,project:string,name:string):string {
    const title=this.name(name),id=randomUUID();
    return this.db.transaction(()=>{
      const parent=this.project(actor,project,['owner','admin']);
      if(this.db.query('SELECT 1 FROM environments WHERE project=? AND name=?').get(project,title))
        throw new Error('Name already used');
      this.requireEnvironmentCapacity();
      this.db.query('INSERT INTO environments VALUES (?,?,?)').run(id,project,title);
      this.db.query('INSERT INTO provision_jobs(environment,runtime,actor,organization,state) VALUES (?,?,?,?,?)')
        .run(id,'e_'+randomBytes(12).toString('hex'),actor,parent.organization,'queued');
      this.record(actor,'environment.created',id,{project});return id;
    }).immediate();
  }
  listProjects(actor:string,organization:string):Project[] {
    return this.db.transaction(()=>{
      this.require(actor,organization,['owner','admin','viewer']);
      return this.db.query<Project,[string]>(`SELECT p.* FROM projects p WHERE p.organization=?
        AND NOT EXISTS (SELECT 1 FROM project_archives a WHERE a.project=p.id) ORDER BY p.id`).all(organization);
    })();
  }
  listEnvironments(actor:string,project:string):EnvironmentStatus[] {
    return this.db.transaction(()=>{
      this.project(actor,project,['owner','admin','viewer']);
      return this.db.query<EnvironmentStatus,[string]>(`SELECT e.id,e.project,e.name,j.state,j.attempt,j.failure
        FROM environments e LEFT JOIN provision_jobs j ON j.environment=e.id WHERE e.project=? AND NOT EXISTS (SELECT 1 FROM environment_lifecycle l WHERE l.environment=e.id AND l.state!='active') ORDER BY e.id`).all(project);
    })();
  }
  /** Every live environment the actor can see, with its project, organization and the actor's
   * role there, for the Supabase-compatible API (src/control/supabase-api.ts). `created_at` is
   * when the audit log recorded the environment's creation. */
  agentDirectory(actor:string):AgentDirectoryEntry[] {
    this.actor(actor);
    return this.db.query<AgentDirectoryEntry,[string]>(`SELECT o.id AS organization,o.name AS organization_name,m.role,
      p.id AS project,p.name AS project_name,e.id AS environment,e.name AS environment_name,j.runtime,j.state,
      (SELECT min(a.at) FROM audit_events a WHERE a.action='environment.created' AND a.subject=e.id) AS created_at
      FROM memberships m JOIN organizations o ON o.id=m.organization JOIN projects p ON p.organization=o.id
      JOIN environments e ON e.project=p.id LEFT JOIN provision_jobs j ON j.environment=e.id
      WHERE m.actor=? AND NOT EXISTS (SELECT 1 FROM environment_lifecycle l WHERE l.environment=e.id AND l.state!='active')
      AND NOT EXISTS (SELECT 1 FROM project_archives a WHERE a.project=p.id)
      ORDER BY o.id,p.id,e.id`).all(actor);
  }
  /** A side-effect-free authorization predicate, used from inside the management guard.
   * Do not call actor()/require() here: those invoke that same guard recursively. */
  agentScopeCurrent(actor:string,scope:{kind:string;id?:string},kind:string,id:string):boolean {
    if(kind==='organizations')return scope.kind!=='project'&&(scope.kind==='all'||scope.kind==='organization'&&scope.id===id)&&
      !!this.db.query('SELECT 1 FROM memberships WHERE actor=? AND organization=?').get(actor,id);
    let row:{organization:string;project:string}|null;
    if(kind==='projects')row=this.db.query<{organization:string;project:string},[string,string]>(`SELECT p.organization,p.id AS project
      FROM projects p JOIN memberships m ON m.organization=p.organization WHERE m.actor=? AND p.id=?
      AND NOT EXISTS (SELECT 1 FROM project_archives a WHERE a.project=p.id)`).get(actor,id);
    else if(kind==='environments')row=this.db.query<{organization:string;project:string},[string,string]>(`SELECT p.organization,p.id AS project
      FROM environments e JOIN projects p ON p.id=e.project JOIN memberships m ON m.organization=p.organization
      WHERE m.actor=? AND e.id=? AND NOT EXISTS (SELECT 1 FROM environment_lifecycle l WHERE l.environment=e.id AND l.state!='active')
      AND NOT EXISTS (SELECT 1 FROM project_archives a WHERE a.project=p.id)`).get(actor,id);
    else return false;
    return !!row&&(scope.kind==='all'||scope.kind==='organization'&&row.organization===scope.id||scope.kind==='project'&&row.project===scope.id);
  }
  withReadyEnvironment<T>(actor:string,environment:string,write:boolean,operation:(job:ProvisionJob)=>T):T {
    return this.db.transaction(()=>{
      this.environmentProject(actor,environment,write?['owner','admin']:['owner','admin','viewer']);
      const job=this.job(environment);
      if(!job||job.state!=='succeeded'||this.runtimeDeleted(job.runtime)) throw new Error('Environment is not ready');
      return operation(job);
    }).immediate();
  }
  /** Studio for one environment, on demand. Owners and admins ask; the supervisor starts or
   * stops it (lab/studio.py) and records the outcome in the same row. */
  studio(actor:string,environment:string):StudioSession {
    this.environmentProject(actor,environment,['owner','admin']);
    const job=this.job(environment);
    if(!job||job.state!=='succeeded'||this.runtimeDeleted(job.runtime))throw new Error('Environment is not ready');
    const row=this.db.query<{desired:string;state:string;failure:string|null;updated_at:number},[string]>(
      'SELECT desired,state,failure,updated_at FROM studio_sessions WHERE runtime=?').get(job.runtime);
    return {runtime:job.runtime,desired:(row?.desired??'stopped') as StudioSession['desired'],
      state:(row?.state??'stopped') as StudioSession['state'],failure:row?.failure??null,updatedAt:row?.updated_at??null};
  }
  /** The console asked for this runtime's Studio and it has not failed. */
  studioStarting(runtime:string):boolean {
    return !!this.db.query("SELECT 1 FROM studio_sessions WHERE runtime=? AND desired='running' AND state IN ('stopped','starting')").get(runtime);
  }
  /** Studio for this runtime is in use now. */
  touchStudio(runtime:string,now=Date.now()):void {
    this.db.query('INSERT INTO studio_activity(runtime,seen_at) VALUES (?,?) ON CONFLICT(runtime) DO UPDATE SET seen_at=excluded.seen_at')
      .run(runtime,now);
  }
  /** Whether this actor may use Studio for this runtime right now: owner or admin of it. */
  studioAllowed(actor:string,runtime:string):boolean {
    const row=this.db.query<{environment:string},[string]>(
      "SELECT environment FROM provision_jobs WHERE runtime=? AND state='succeeded' AND NOT EXISTS (SELECT 1 FROM environment_lifecycle l WHERE l.runtime=provision_jobs.runtime AND l.state!='active')").get(runtime);
    if(!row)return false;
    try{this.environmentProject(actor,row.environment,['owner','admin']);return true;}catch{return false;}
  }
  /** One coherent metadata snapshot for an authenticated Studio session and its selections. */
  studioNavigation(actor:string,runtime:string,organization?:string,project?:string):StudioNavigation {
    return this.db.transaction(()=>{
      if(!this.studioAllowed(actor,runtime))throw new Error('Forbidden');
      const current=this.db.query<{organization:string;organizationName:string;project:string;projectName:string;environment:string;environmentName:string},[string]>(`
        SELECT o.id organization,o.name organizationName,p.id project,p.name projectName,e.id environment,e.name environmentName
        FROM provision_jobs j JOIN environments e ON e.id=j.environment
        JOIN projects p ON p.id=e.project JOIN organizations o ON o.id=p.organization
        WHERE j.runtime=? AND j.state='succeeded'`).get(runtime);
      if(!current)throw new Error('Forbidden');
      const organizations=this.db.query<{id:string;name:string},[string]>(`
        SELECT o.id,o.name FROM organizations o JOIN memberships m ON m.organization=o.id
        WHERE m.actor=? AND m.role IN ('owner','admin') ORDER BY o.name COLLATE NOCASE,o.id`).all(actor);
      const selectedOrganization=organization===undefined?current.organization:organization;
      if(!organizations.some(item=>item.id===selectedOrganization))throw new Error('Forbidden');
      const projects=this.db.query<{id:string;name:string},[string]>(`
        SELECT p.id,p.name FROM projects p WHERE p.organization=?
        AND NOT EXISTS (SELECT 1 FROM project_archives a WHERE a.project=p.id) ORDER BY p.name COLLATE NOCASE,p.id`).all(selectedOrganization);
      const selectedProject=project===undefined
        ?(selectedOrganization===current.organization?current.project:projects[0]?.id??null):project;
      if(selectedProject!==null&&!projects.some(item=>item.id===selectedProject))throw new Error('Forbidden');
      const environments=selectedProject===null?[]:this.db.query<{id:string;name:string;ready:number;state:string},[string]>(`
        SELECT e.id,e.name,CASE WHEN j.state='succeeded' THEN 1 ELSE 0 END ready,
          CASE WHEN j.state='succeeded' THEN COALESCE(s.state,'stopped') ELSE 'unavailable' END state
        FROM environments e LEFT JOIN provision_jobs j ON j.environment=e.id
        LEFT JOIN studio_sessions s ON s.runtime=j.runtime
        WHERE e.project=? ORDER BY e.name COLLATE NOCASE,e.id`).all(selectedProject)
        .map(item=>({...item,ready:Boolean(item.ready)}));
      return {current:{organization:{id:current.organization,name:current.organizationName},
        project:{id:current.project,name:current.projectName},environment:{id:current.environment,name:current.environmentName}},
        organizations,projects,environments,selection:{organization:selectedOrganization,project:selectedProject}};
    })();
  }
  requestStudio(actor:string,environment:string,desired:'running'|'stopped'):StudioSession {
    return this.db.transaction(()=>{
      const current=this.studio(actor,environment);
      this.db.query(`INSERT INTO studio_sessions(runtime,desired,state,failure,actor,updated_at) VALUES (?,?,'stopped',NULL,?,?)
        ON CONFLICT(runtime) DO UPDATE SET desired=excluded.desired,actor=excluded.actor,updated_at=excluded.updated_at,
        failure=CASE WHEN excluded.desired='running' THEN NULL ELSE studio_sessions.failure END`)
        .run(current.runtime,desired,actor,Date.now());
      this.record(actor,desired==='running'?'studio.requested':'studio.stop_requested',environment,{});
      return this.studio(actor,environment);
    }).immediate();
  }
  /** An environment's guaranteed share of the application gateway. Members of its organization
   * read the share; installation operators also see the whole gateway and its allocation, which
   * spans every client, so no client learns another's. */
  gatewayShareState(actor:string,environment:string):GatewayShareState {
    const operator=this.installationOperator(actor);
    if(!operator)this.environmentProject(actor,environment,['owner','admin','viewer']);
    const job=this.job(environment);
    if(!job||job.state!=='succeeded'||this.runtimeDeleted(job.runtime))throw new Error('Environment is not ready');
    const share={share:this.gatewayShare(job.runtime)??GATEWAY.share,default:GATEWAY.share,ceiling:GATEWAY.ceiling,operator};
    return operator?{...share,total:GATEWAY.total,allocated:this.allocatedShares()}:share;
  }
  /** Only installation operators change a share: an organization is a client, and room given
   * to one client is room taken from another. Refused when the shares of all ready environments
   * would exceed the gateway, so every guarantee can hold at once. */
  setGatewayShare(actor:string,environment:string,share:number):GatewayShareState {
    return this.db.transaction(()=>{
      if(!this.installationOperator(actor))throw new Error('Forbidden');
      if(!Number.isSafeInteger(share)||share<1||share>GATEWAY.ceiling)throw new Error('Invalid share');
      const job=this.job(environment);
      if(!job||job.state!=='succeeded'||this.runtimeDeleted(job.runtime))throw new Error('Environment is not ready');
      const current=this.gatewayShare(job.runtime)??GATEWAY.share;
      if(share>current&&this.allocatedShares()-current+share>GATEWAY.total)throw new Error('Shares exceed gateway capacity');
      this.db.query(`INSERT INTO gateway_shares(runtime,share,actor,updated_at) VALUES (?,?,?,?)
        ON CONFLICT(runtime) DO UPDATE SET share=excluded.share,actor=excluded.actor,updated_at=excluded.updated_at`)
        .run(job.runtime,share,actor,Date.now());
      this.record(actor,'gateway.share_changed',environment,{from:current,to:share});
      return this.gatewayShareState(actor,environment);
    }).immediate();
  }
  /** The recorded share of one runtime, for the gateway; undefined means the default. */
  gatewayShare(runtime:string):number|undefined {
    return this.db.query<{share:number},[string]>('SELECT share FROM gateway_shares WHERE runtime=?').get(runtime)?.share;
  }
  private allocatedShares():number {
    return this.db.query<{n:number},[number]>(`SELECT coalesce(sum(coalesce(g.share,?)),0) n FROM provision_jobs j
      LEFT JOIN gateway_shares g ON g.runtime=j.runtime WHERE j.state='succeeded' AND NOT EXISTS (SELECT 1 FROM environment_lifecycle l WHERE l.runtime=j.runtime AND l.state='purged')`).get(GATEWAY.share)!.n;
  }
  /** Sign-in settings for one environment. Owners and admins save them; the supervisor applies
   * the pending revision (lab/auth_settings.py) and records the outcome in the same row. */
  signIn(actor:string,environment:string):SignInState {
    this.environmentProject(actor,environment,['owner','admin']);
    const job=this.job(environment);
    if(!job||job.state!=='succeeded'||this.runtimeDeleted(job.runtime))throw new Error('Environment is not ready');
    const row=this.db.query<{revision:number;applied:number|null;state:string;failure:string|null;updated_at:number},[string]>(
      'SELECT revision,applied,state,failure,updated_at FROM auth_settings WHERE runtime=?').get(job.runtime);
    return {runtime:job.runtime,revision:row?.revision??0,applied:row?.applied??null,
      state:(row?.state??'unconfigured') as SignInState['state'],failure:row?.failure??null,updatedAt:row?.updated_at??null};
  }
  requestSignIn(actor:string,environment:string,revision:number,changed:string[]=[]):SignInState {
    return this.db.transaction(()=>{
      const current=this.signIn(actor,environment);
      this.db.query(`INSERT INTO auth_settings(runtime,revision,applied,state,failure,actor,updated_at) VALUES (?,?,NULL,'pending',NULL,?,?)
        ON CONFLICT(runtime) DO UPDATE SET revision=excluded.revision,state='pending',failure=NULL,actor=excluded.actor,
        updated_at=excluded.updated_at`).run(current.runtime,revision,actor,Date.now());
      // Key names only, never values: the audit log must not hold a setting someone may treat as private.
      this.record(actor,'sign_in.saved',environment,{revision,changed:changed.join(',')});
      return this.signIn(actor,environment);
    }).immediate();
  }
  /** A single sign-on provider added to or removed from an environment's Auth (src/control/auth-admin.ts). Only its id is recorded. */
  recordSsoProvider(actor:string,environment:string,action:'sso_provider.created'|'sso_provider.removed',provider:string) {
    this.signIn(actor,environment);
    this.record(actor,action,environment,{provider});
  }
  /** Data API settings for one environment: the schemas PostgREST exposes, its extra search path
   * and row limit. Owners and admins save them; the supervisor applies them (lab/data_api.py) and
   * records the outcome in the same row. Without a row, PostgREST serves its defaults. */
  dataApi(actor:string,environment:string,roles:MembershipRole[]=['owner','admin']):DataApiState {
    this.environmentProject(actor,environment,roles);
    const job=this.job(environment);
    if(!job||job.state!=='succeeded'||this.runtimeDeleted(job.runtime))throw new Error('Environment is not ready');
    const row=this.db.query<{schemas:string;extra_search_path:string;max_rows:number|null;served_schemas:string|null;
      served_extra_search_path:string|null;served_max_rows:number|null;applied_schemas:string|null;applied_extra_search_path:string|null;
      applied_max_rows:number|null;start_report:string|null;state:string;failure:string|null;updated_at:number},[string]>(
      `SELECT schemas,extra_search_path,max_rows,served_schemas,served_extra_search_path,served_max_rows,applied_schemas,
       applied_extra_search_path,applied_max_rows,start_report,state,failure,updated_at FROM data_api_settings WHERE runtime=?`).get(job.runtime);
    const defaults={...DATA_API_DEFAULT,schemas:[...DATA_API_DEFAULT.schemas],extraSearchPath:[...DATA_API_DEFAULT.extraSearchPath]};
    if(!row)return {runtime:job.runtime,...defaults,state:'default',failure:null,updatedAt:null,served:defaults,applied:defaults,report:null};
    const served=row.served_schemas===null?defaults:{schemas:row.served_schemas.split(','),
      extraSearchPath:(row.served_extra_search_path??'public').split(','),maxRows:row.served_max_rows};
    const applied=row.applied_schemas===null?defaults:{schemas:row.applied_schemas.split(','),
      extraSearchPath:(row.applied_extra_search_path??'public').split(','),maxRows:row.applied_max_rows};
    // The empty platform schema alone means the Data API is off: no schema to show.
    const own=(list:string)=>list.split(',').filter(name=>name!==DATA_API_EMPTY);
    if(applied.schemas.join()===DATA_API_EMPTY)applied.schemas=[];
    return {runtime:job.runtime,schemas:own(row.schemas),extraSearchPath:row.extra_search_path.split(','),maxRows:row.max_rows,
      state:row.state as DataApiState['state'],failure:row.failure,updatedAt:row.updated_at,served,applied,report:row.start_report};
  }
  requestDataApi(actor:string,environment:string,settings:DataApiSettings):DataApiState {
    return this.db.transaction(()=>{
      const current=this.dataApi(actor,environment);
      if(current.state==='pending')throw new Error('Data API change in progress');
      this.db.query(`INSERT INTO data_api_settings(runtime,schemas,extra_search_path,max_rows,state,failure,actor,updated_at) VALUES (?,?,?,?,'pending',NULL,?,?)
        ON CONFLICT(runtime) DO UPDATE SET schemas=excluded.schemas,extra_search_path=excluded.extra_search_path,max_rows=excluded.max_rows,
        state='pending',failure=NULL,actor=excluded.actor,updated_at=excluded.updated_at`)
        .run(current.runtime,settings.schemas.join(','),settings.extraSearchPath.join(','),settings.maxRows,actor,Date.now());
      this.record(actor,'data_api.saved',environment,{schemas:settings.schemas,extraSearchPath:settings.extraSearchPath,maxRows:settings.maxRows});
      return this.dataApi(actor,environment);
    }).immediate();
  }
  /** Realtime for one environment. Owners and admins turn it on or off; the supervisor applies
   * it (lab/realtime.py) and records the outcome in the same row. */
  realtime(actor:string,environment:string):RealtimeState {
    this.environmentProject(actor,environment,['owner','admin']);
    const job=this.job(environment);
    if(!job||job.state!=='succeeded'||this.runtimeDeleted(job.runtime))throw new Error('Environment is not ready');
    const row=this.db.query<{desired:string;state:string;failure:string|null;updated_at:number},[string]>(
      'SELECT desired,state,failure,updated_at FROM realtime_settings WHERE runtime=?').get(job.runtime);
    return {runtime:job.runtime,desired:(row?.desired??'off') as RealtimeState['desired'],state:(row?.state??'off') as RealtimeState['state'],
      failure:row?.failure??null,updatedAt:row?.updated_at??null};
  }
  requestRealtime(actor:string,environment:string,on:boolean):RealtimeState {
    return this.db.transaction(()=>{
      const current=this.realtime(actor,environment);
      if(current.state==='pending')throw new Error('Realtime change in progress');
      this.db.query(`INSERT INTO realtime_settings(runtime,desired,state,failure,actor,updated_at) VALUES (?,?,'pending',NULL,?,?)
        ON CONFLICT(runtime) DO UPDATE SET desired=excluded.desired,state='pending',failure=NULL,actor=excluded.actor,
        updated_at=excluded.updated_at`).run(current.runtime,on?'on':'off',actor,Date.now());
      this.saveMode(current.runtime,'realtime',on?'on':'off',actor);
      this.record(actor,on?'realtime.requested':'realtime.stop_requested',environment,{});
      return this.realtime(actor,environment);
    }).immediate();
  }
  /** Scheduled jobs (`cron.schedule`, `net.http_*`) for one environment, kept like Realtime: owners and
   * admins turn them on or off, and the supervisor applies it (lab/realtime.py, docs/guides/scheduled-jobs.md). */
  scheduledJobs(actor:string,environment:string):RealtimeState {
    this.environmentProject(actor,environment,['owner','admin']);
    const job=this.job(environment);
    if(!job||job.state!=='succeeded'||this.runtimeDeleted(job.runtime))throw new Error('Environment is not ready');
    const row=this.db.query<{desired:string;state:string;failure:string|null;updated_at:number},[string]>(
      'SELECT desired,state,failure,updated_at FROM scheduled_jobs WHERE runtime=?').get(job.runtime);
    return {runtime:job.runtime,desired:(row?.desired??'off') as RealtimeState['desired'],state:(row?.state??'off') as RealtimeState['state'],
      failure:row?.failure??null,updatedAt:row?.updated_at??null};
  }
  requestScheduledJobs(actor:string,environment:string,on:boolean):RealtimeState {
    return this.db.transaction(()=>{
      const current=this.scheduledJobs(actor,environment);
      if(current.state==='pending')throw new Error('Scheduled jobs change in progress');
      this.db.query(`INSERT INTO scheduled_jobs(runtime,desired,state,failure,actor,updated_at) VALUES (?,?,'pending',NULL,?,?)
        ON CONFLICT(runtime) DO UPDATE SET desired=excluded.desired,state='pending',failure=NULL,actor=excluded.actor,
        updated_at=excluded.updated_at`).run(current.runtime,on?'on':'off',actor,Date.now());
      this.record(actor,on?'scheduled_jobs.requested':'scheduled_jobs.stop_requested',environment,{});
      return this.scheduledJobs(actor,environment);
    }).immediate();
  }
  /** Edge Functions for one environment, kept like Realtime: owners and admins turn the runtime
   * on or off, deploying a function turns it on, and the supervisor applies it (lab/realtime.py). */
  functions(actor:string,environment:string):RealtimeState {
    this.environmentProject(actor,environment,['owner','admin']);
    const job=this.job(environment);
    if(!job||job.state!=='succeeded'||this.runtimeDeleted(job.runtime))throw new Error('Environment is not ready');
    const row=this.db.query<{desired:string;state:string;failure:string|null;updated_at:number},[string]>(
      'SELECT desired,state,failure,updated_at FROM functions_settings WHERE runtime=?').get(job.runtime);
    return {runtime:job.runtime,desired:(row?.desired??'off') as RealtimeState['desired'],state:(row?.state??'off') as RealtimeState['state'],
      failure:row?.failure??null,updatedAt:row?.updated_at??null};
  }
  requestFunctions(actor:string,environment:string,on:boolean):RealtimeState {
    return this.db.transaction(()=>{
      const current=this.functions(actor,environment);
      if(current.state==='pending')throw new Error('Edge Functions change in progress');
      this.db.query(`INSERT INTO functions_settings(runtime,desired,state,failure,actor,updated_at) VALUES (?,?,'pending',NULL,?,?)
        ON CONFLICT(runtime) DO UPDATE SET desired=excluded.desired,state='pending',failure=NULL,actor=excluded.actor,
        updated_at=excluded.updated_at`).run(current.runtime,on?'on':'off',actor,Date.now());
      this.saveMode(current.runtime,'functions',on?'on':'off',actor);
      this.record(actor,on?'functions.requested':'functions.stop_requested',environment,{});
      return this.functions(actor,environment);
    }).immediate();
  }
  /** The five optional services of one environment as the Services page shows them: what is asked for and what the supervisor
   * last did, never a key or a secret. Readable by every member; turning one on or off stays with owners and admins. */
  services(actor:string,environment:string):ServicesState {
    return this.db.transaction(()=>{
      this.environmentProject(actor,environment,['owner','admin','viewer']);
      const job=this.job(environment);
      if(!job||job.state!=='succeeded'||this.runtimeDeleted(job.runtime))throw new Error('Environment is not ready');
      return {...this.servicesOf(job.runtime),actorCanChange:this.canChangeServices(actor,environment)};
    }).immediate();
  }
  /** The five services of a ready runtime without an actor: for `services` and for the unused service check. */
  servicesOf(runtime:string):Omit<ServicesState,'actorCanChange'> {
    const read=(table:string)=>{
      const row=this.db.query<{desired:string;state:string;failure:string|null;updated_at:number},[string]>(
        `SELECT desired,state,failure,updated_at FROM ${table} WHERE runtime=?`).get(runtime);
      return {desired:(row?.desired??'off') as 'on'|'off',state:(row?.state??'off') as ServiceRow['state'],failure:row?.failure??null,updatedAt:row?.updated_at??null};
    };
    const studio=this.db.query<{desired:string;state:string;failure:string|null;updated_at:number},[string]>(
      'SELECT desired,state,failure,updated_at FROM studio_sessions WHERE runtime=?').get(runtime);
    const studioState=studio?.state==='running'?'on':studio?.state==='starting'?'pending':studio?.state==='failed'?'failed':'off';
    return {runtime,
      realtime:read('realtime_settings'),functions:read('functions_settings'),database:read('database_access'),cron:read('scheduled_jobs'),
      // Studio's own failure text is an exception message: owners and admins read it on the Studio page, other members get a fixed sentence.
      studio:{desired:studio?.desired==='running'?'on':'off',state:studioState,failure:studio?.failure?'Studio could not start. Open it again; if it keeps failing, ask the installation operator.':null,updatedAt:studio?.updated_at??null} as ServiceRow,
      activity:this.serviceActivity(runtime),
      modes:{realtime:this.serviceMode(runtime,'realtime'),functions:this.serviceMode(runtime,'functions')},killSwitch:this.installationServices().killSwitch,
      onDemandAvailable:{realtime:this.onDemandAvailable('realtime'),functions:this.onDemandAvailable('functions')}};
  }
  private canChangeServices(actor:string,environment:string):boolean {
    try{this.environmentProject(actor,environment,['owner','admin']);return true;}catch{return false;}
  }
  /** Last use of each service of a runtime, in milliseconds, from what the gateway wrote and Studio's own mark. */
  serviceActivity(runtime:string):Record<string,number> {
    const out:Record<string,number>={};
    for(const row of this.db.query<{service:string;last_at:number},[string]>('SELECT service,last_at FROM service_activity WHERE runtime=?').all(runtime))out[row.service]=row.last_at;
    const studio=this.db.query<{seen_at:number},[string]>('SELECT seen_at FROM studio_activity WHERE runtime=?').get(runtime);
    if(studio)out.studio=studio.seen_at;
    return out;
  }
  /** The gateway's counters, kept at most once a minute. A later time wins; an earlier one never replaces it. */
  saveServiceActivity(rows:{runtime:string;service:string;at:number}[]):void {
    if(!rows.length)return;
    this.db.transaction(()=>{
      const statement=this.db.query('INSERT INTO service_activity(runtime,service,last_at) VALUES (?,?,?) ON CONFLICT(runtime,service) DO UPDATE SET last_at=max(last_at,excluded.last_at)');
      for(const row of rows)statement.run(row.runtime,row.service,row.at);
    }).immediate();
  }
  /** Installation wide settings of the optional services, with their defaults. */
  installationServices():InstallationServices {
    const value=(key:string)=>this.db.query<{value:string},[string]>('SELECT value FROM installation_services WHERE key=?').get(key)?.value;
    const mode=value('default_mode');
    return {unusedDays:unusedDays(value('unused_days')),killSwitch:value('kill_switch')==='1',defaultMode:mode==='on_demand'?'on_demand':mode==='off'?'off':DEFAULT_NEW_MODE,realtimeOnDemand:value('realtime_on_demand')==='1',
      idleMinutes:{realtime:idleMinutes(value('idle_realtime'),'realtime'),functions:idleMinutes(value('idle_functions'),'functions')},
      limits:{wakesPerHour:WAKES_PER_HOUR,holdSeconds:HOLD_MS/1000}};
  }
  /** Only installation operators change them. A value outside its floor and ceiling is refused, never clamped; each change is an audit event. */
  setInstallationServices(actor:string,patch:{unusedDays?:number;killSwitch?:boolean;defaultMode?:string;realtimeOnDemand?:boolean;idleMinutes?:Partial<Record<OnDemandService,number>>}):InstallationServices {
    return this.db.transaction(()=>{
      if(!this.installationOperator(actor))throw new Error('Forbidden');
      const before=this.installationServices();
      const write=(key:string,value:string,setting:string,from:unknown,to:unknown)=>{
        this.db.query('INSERT INTO installation_services(key,value,actor,updated_at) VALUES (?,?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,actor=excluded.actor,updated_at=excluded.updated_at')
          .run(key,value,actor,Date.now());
        this.record(actor,'services.settings_changed','installation',{setting,from,to});
      };
      if(patch.unusedDays!==undefined){
        if(!Number.isSafeInteger(patch.unusedDays)||patch.unusedDays<UNUSED_FLOOR_DAYS||patch.unusedDays>UNUSED_CEILING_DAYS)throw new Error('Invalid services setting');
        if(patch.unusedDays!==before.unusedDays)write('unused_days',String(patch.unusedDays),'unused_days',before.unusedDays,patch.unusedDays);
      }
      if(patch.killSwitch!==undefined){
        if(typeof patch.killSwitch!=='boolean')throw new Error('Invalid services setting');
        if(patch.killSwitch!==before.killSwitch)write('kill_switch',patch.killSwitch?'1':'0','kill_switch',before.killSwitch,patch.killSwitch);
      }
      if(patch.realtimeOnDemand!==undefined){
        if(typeof patch.realtimeOnDemand!=='boolean')throw new Error('Invalid services setting');
        if(patch.realtimeOnDemand!==before.realtimeOnDemand)write('realtime_on_demand',patch.realtimeOnDemand?'1':'0','realtime_on_demand',before.realtimeOnDemand,patch.realtimeOnDemand);
      }
      if(patch.defaultMode!==undefined){
        if(patch.defaultMode!=='off'&&patch.defaultMode!=='on_demand')throw new Error('Invalid services setting');
        if(patch.defaultMode!==before.defaultMode)write('default_mode',patch.defaultMode,'default_mode',before.defaultMode,patch.defaultMode);
      }
      for(const service of ON_DEMAND_SERVICES){
        const minutes=patch.idleMinutes?.[service];
        if(minutes===undefined)continue;
        if(!validIdleMinutes(minutes))throw new Error('Invalid services setting');
        if(minutes!==before.idleMinutes[service])write('idle_'+service,String(minutes),'idle_'+service,before.idleMinutes[service],minutes);
      }
      return this.installationServices();
    }).immediate();
  }
  /** Whether On demand can be chosen for this service on this installation. */
  onDemandAvailable(service:OnDemandService):boolean {return ON_DEMAND_BY_DEFAULT[service]||(service==='realtime'&&this.installationServices().realtimeOnDemand);}
  private settingsTable(service:OnDemandService){return service==='realtime'?'realtime_settings':'functions_settings';}
  /** The saved mode of a service of a runtime, or the one its settings row implies (on if it is asked to run, otherwise off). */
  serviceMode(runtime:string,service:OnDemandService):ServiceModeState {
    const row=this.db.query<{mode:string;idle_minutes:number|null},[string,string]>('SELECT mode,idle_minutes FROM service_modes WHERE runtime=? AND service=?').get(runtime,service);
    if(row&&isMode(row.mode))return {mode:row.mode,idleMinutes:idleMinutes(row.idle_minutes??this.installationServices().idleMinutes[service],service),saved:true};
    const settings=this.db.query<{desired:string;state:string},[string]>(`SELECT desired,state FROM ${this.settingsTable(service)} WHERE runtime=?`).get(runtime);
    return {mode:settings&&(settings.desired==='on'||settings.state==='on')?'on':'off',idleMinutes:this.installationServices().idleMinutes[service],saved:false};
  }
  /** Saves the mode a person (or the default for a new environment) chose, keeping the quiet period unless a new one is given. Records a change. */
  private saveMode(runtime:string,service:OnDemandService,mode:Mode,actor:string,idle?:number,reason='user'):void {
    const before=this.serviceMode(runtime,service);
    const minutes=idle??before.idleMinutes;
    const environment=this.db.query<{environment:string},[string]>('SELECT environment FROM provision_jobs WHERE runtime=?').get(runtime)?.environment??runtime;
    this.db.query('INSERT INTO service_modes(runtime,service,mode,idle_minutes,actor,updated_at) VALUES (?,?,?,?,?,?) ON CONFLICT(runtime,service) DO UPDATE SET mode=excluded.mode,idle_minutes=excluded.idle_minutes,actor=excluded.actor,updated_at=excluded.updated_at')
      .run(runtime,service,mode,minutes,actor,Date.now());
    // A choice that changes nothing is not an event; the default given to a new environment is, once, so the audit trail says where its mode came from.
    if(before.mode!==mode||before.idleMinutes!==minutes||reason==='default')
      this.record(actor,service+'.mode_changed',environment,{from:before.mode,to:mode,idle_minutes:minutes,reason});
  }
  /** A new environment gets the installation's default mode for Realtime and Edge Functions; an environment that exists keeps what it has. */
  private applyDefaultModes(environment:string):void {
    const job=this.job(environment);
    if(!job)return;
    const defaults=this.installationServices();
    if(defaults.defaultMode!=='on_demand')return;
    for(const service of ON_DEMAND_SERVICES){
      if(!this.onDemandAvailable(service))continue;
      if(this.db.query('SELECT 1 FROM service_modes WHERE runtime=? AND service=?').get(job.runtime,service))continue;
      const settings=this.db.query<{desired:string}, [string]>(`SELECT desired FROM ${this.settingsTable(service)} WHERE runtime=?`).get(job.runtime);
      if(settings?.desired==='on')continue;
      this.saveMode(job.runtime,service,'on_demand','system:default',defaults.idleMinutes[service],'default');
    }
  }
  /** Chooses Off, On or On demand for a service of an environment (owners and admins). On starts it now when it is not running; Off stops it;
   * On demand never starts or stops anything by itself: a running service sleeps after its quiet period, a sleeping one stays asleep until used.
   * `idle` is the quiet period in minutes (floor 5), kept when omitted. */
  setServiceMode(actor:string,environment:string,service:OnDemandService,mode:Mode,idle?:number):{runtime:string;mode:ServiceModeState;state:ServiceRow} {
    return this.db.transaction(()=>{
      this.environmentProject(actor,environment,['owner','admin']);
      const job=this.job(environment);
      if(!job||job.state!=='succeeded'||this.runtimeDeleted(job.runtime))throw new Error('Environment is not ready');
      if(!ON_DEMAND_SERVICES.includes(service)||!isMode(mode)||(idle!==undefined&&!validIdleMinutes(idle))||(mode==='on_demand'&&!this.onDemandAvailable(service)))throw new Error('Invalid services setting');
      const row=this.servicesOf(job.runtime)[service];
      if(row.state==='pending')throw new Error(service==='realtime'?'Realtime change in progress':'Edge Functions change in progress');
      this.saveMode(job.runtime,service,mode,actor,idle);
      const running=row.state==='on';
      if(mode==='on'&&!running)this.writeRequest(job.runtime,service,true,actor,service+'.requested',environment,{reason:'user'});
      if(mode==='off'&&(running||row.desired==='on'))this.writeRequest(job.runtime,service,false,actor,service+'.stop_requested',environment,{reason:'user'});
      return {runtime:job.runtime,mode:this.serviceMode(job.runtime,service),state:this.servicesOf(job.runtime)[service]};
    }).immediate();
  }
  private writeRequest(runtime:string,service:OnDemandService,on:boolean,actor:string,action:string,environment:string,detail:object):void {
    this.db.query(`INSERT INTO ${this.settingsTable(service)}(runtime,desired,state,failure,actor,updated_at) VALUES (?,?,'pending',NULL,?,?)
      ON CONFLICT(runtime) DO UPDATE SET desired=excluded.desired,state='pending',failure=NULL,actor=excluded.actor,updated_at=excluded.updated_at`)
      .run(runtime,on?'on':'off',actor,Date.now());
    this.record(actor,action,environment,detail);
  }
  /** The gateway or the sleeper asks the supervisor to wake or put to sleep a service (reason `wake`, `idle` or `kill_switch`), without touching
   * the saved mode. `pending` when a change is already running, `noop` when it already is as asked (`force` asks again for a service the catalog calls on but whose container is not running). Every request is an audit event with its actor and reason. */
  requestServiceChange(runtime:string,service:OnDemandService,on:boolean,actor:string,reason:'wake'|'idle'|'kill_switch',force=false):'requested'|'pending'|'noop' {
    return this.db.transaction(()=>{
      const job=this.db.query<ProvisionJob,[string]>('SELECT * FROM provision_jobs WHERE runtime=?').get(runtime);
      if(!job||!this.runtimeReady(runtime))throw new Error('Environment is not ready');
      const row=this.servicesOf(runtime)[service];
      if(row.state==='pending')return 'pending' as const;
      if(on&&row.state==='on'&&!force||!on&&row.state!=='on'&&row.desired==='off')return 'noop' as const;
      this.writeRequest(runtime,service,on,actor,service+(on?'.wake_requested':'.sleep_requested'),job.environment,{reason});
      return 'requested' as const;
    }).immediate();
  }
  /** The one settings row of a service: what the gateway's hot path needs, in a single query. */
  serviceRow(runtime:string,service:OnDemandService):ServiceRow {
    const row=this.db.query<{desired:string;state:string;failure:string|null;updated_at:number;actor:string},[string]>(
      `SELECT desired,state,failure,updated_at,actor FROM ${this.settingsTable(service)} WHERE runtime=?`).get(runtime);
    return {desired:(row?.desired??'off') as 'on'|'off',state:(row?.state??'off') as ServiceRow['state'],failure:row?.failure??null,updatedAt:row?.updated_at??null};
  }
  /** A request arrived while the sleeper's stop was still waiting for the supervisor: the stop is called off, so a service that is running is not
   * stopped and started again for the one who is waiting. Only a stop asked for by the sleeper and not yet applied is called off. */
  cancelSleep(runtime:string,service:OnDemandService):boolean {
    return this.db.transaction(()=>{
      const result=this.db.query(`UPDATE ${this.settingsTable(service)} SET desired='on',state='on',failure=NULL,actor='system:wake' WHERE runtime=? AND state='pending' AND desired='off' AND actor='system:idle'`).run(runtime);
      if(result.changes!==1)return false;
      const job=this.db.query<{environment:string},[string]>('SELECT environment FROM provision_jobs WHERE runtime=?').get(runtime);
      if(job)this.record('system:wake',service+'.sleep_cancelled',job.environment,{reason:'wake'});
      return true;
    }).immediate();
  }
  /** Wakes of one service of a runtime asked for by requests (not by the kill switch) in the last hour. */
  wakesInWindow(runtime:string,service:OnDemandService,now=Date.now()):number {
    const job=this.db.query<{environment:string},[string]>('SELECT environment FROM provision_jobs WHERE runtime=?').get(runtime);
    if(!job)return 0;
    return this.db.query<{count:number},[string,string,number]>(`SELECT count(*) count FROM audit_events WHERE action=? AND subject=? AND at>? AND detail LIKE '%"reason":"wake"%'`)
      .get(service+'.wake_requested',job.environment,now-WAKE_WINDOW_MS)!.count;
  }
  /** Every ready runtime and service saved as On demand: what the sleeper looks at. */
  onDemandTargets():{runtime:string;service:OnDemandService;idleMinutes:number}[] {
    const out:{runtime:string;service:OnDemandService;idleMinutes:number}[]=[];
    for(const row of this.db.query<{runtime:string;service:string},[]>("SELECT m.runtime runtime,m.service service FROM service_modes m WHERE m.mode='on_demand' ORDER BY m.runtime,m.service").all()){
      if(!this.runtimeReady(row.runtime)||!ON_DEMAND_SERVICES.includes(row.service as OnDemandService))continue;
      const service=row.service as OnDemandService;
      out.push({runtime:row.runtime,service,idleMinutes:this.serviceMode(row.runtime,service).idleMinutes});
    }
    return out;
  }
  /** The last request to clear Docker's build cache, or null. */
  hostAction(action:HostActionKind):HostActionState|null {
    const row=this.db.query<{state:string;actor:string;requested_at:number;finished_at:number|null;reclaimed_bytes:number|null;failure:string|null},[string]>(
      'SELECT state,actor,requested_at,finished_at,reclaimed_bytes,failure FROM host_actions WHERE action=?').get(action);
    return row?{state:row.state as HostActionState['state'],requestedAt:row.requested_at,finishedAt:row.finished_at,reclaimedBytes:row.reclaimed_bytes,failure:row.failure}:null;
  }
  /** An installation operator asks the supervisor to clear Docker's build cache (and nothing else: lab/build_cache.py runs one prune). One at a time. */
  requestHostAction(actor:string,action:HostActionKind):HostActionState {
    return this.db.transaction(()=>{
      if(!this.installationOperator(actor))throw new Error('Forbidden');
      if(action!=='build_cache_clear')throw new Error('Invalid host action');
      const current=this.hostAction(action);
      // A request the supervisor never finished (it died mid run) stops blocking after half an hour.
      if(current&&(current.state==='pending'||current.state==='running')&&Date.now()-current.requestedAt<30*60_000)throw new Error('Host action in progress');
      this.db.query(`INSERT INTO host_actions(action,state,actor,requested_at,finished_at,reclaimed_bytes,failure) VALUES (?,'pending',?,?,NULL,NULL,NULL)
        ON CONFLICT(action) DO UPDATE SET state='pending',actor=excluded.actor,requested_at=excluded.requested_at,finished_at=NULL,reclaimed_bytes=NULL,failure=NULL`).run(action,actor,Date.now());
      this.record(actor,'host.build_cache_clear_requested','installation',{});
      return this.hostAction(action)!;
    }).immediate();
  }
  /** Every runtime that is ready (not deleted, not being restored). */
  readyRuntimes():string[] {
    return this.db.query<{runtime:string},[]>("SELECT runtime FROM provision_jobs WHERE state='succeeded' AND NOT EXISTS (SELECT 1 FROM environment_lifecycle l WHERE l.runtime=provision_jobs.runtime AND l.state!='active') ORDER BY runtime").all().map(row=>row.runtime);
  }
  /** One operator notice that an optional service sits unused, at most once every 14 days per service, and only for a ready runtime.
   * Returns whether a notice was written. Nothing about the service changes. */
  noticeUnusedService(runtime:string,service:'realtime'|'functions',days:number,memoryMib:number,now=Date.now()):boolean {
    return this.db.transaction(()=>{
      const job=this.db.query<ProvisionJob,[string]>('SELECT * FROM provision_jobs WHERE runtime=?').get(runtime);
      if(!job||!this.runtimeReady(runtime))return false;
      const last=this.db.query<{notified_at:number},[string,string]>('SELECT notified_at FROM service_hints WHERE runtime=? AND service=?').get(runtime,service)?.notified_at;
      if(last!==undefined&&now-last<NOTIFY_EVERY_MS)return false;
      this.notify('service.unused','info','service.unused|'+runtime+'|'+service,this.notificationScope(job.environment,job.organization,job.runtime),
        'system:gateway','service_unused',{service,days,memory_mib:memoryMib});
      this.db.query('INSERT INTO service_hints(runtime,service,notified_at) VALUES (?,?,?) ON CONFLICT(runtime,service) DO UPDATE SET notified_at=excluded.notified_at').run(runtime,service,now);
      return true;
    }).immediate();
  }
  /** Direct database access for one environment: the developer login is on or off, and a new
   * password is a request to turn it on again. The supervisor applies it (lab/realtime.py). */
  databaseAccess(actor:string,environment:string):RealtimeState {
    this.environmentProject(actor,environment,['owner','admin']);
    const job=this.job(environment);
    if(!job||job.state!=='succeeded'||this.runtimeDeleted(job.runtime))throw new Error('Environment is not ready');
    const row=this.db.query<{desired:string;state:string;failure:string|null;updated_at:number},[string]>(
      'SELECT desired,state,failure,updated_at FROM database_access WHERE runtime=?').get(job.runtime);
    return {runtime:job.runtime,desired:(row?.desired??'off') as RealtimeState['desired'],state:(row?.state??'off') as RealtimeState['state'],
      failure:row?.failure??null,updatedAt:row?.updated_at??null};
  }
  /** One read-only direct workflow snapshot under current management and owner authority. */
  databaseWorkflowState(actor:string,environment:string,epoch:number,expectedRuntime?:string):RealtimeState {
    return this.db.transaction(()=>{
      if(!Number.isSafeInteger(epoch)||epoch<0||this.managementSecurity.epoch(actor)!==epoch)
        throw new Error('Forbidden');
      const state=this.databaseAccess(actor,environment);
      if(expectedRuntime!==undefined&&state.runtime!==expectedRuntime)throw new Error('Forbidden');
      return state;
    }).immediate();
  }
  /** Whether this environment may be reached on the external database listener (src/http/database-external.ts).
   * Read by the listener for every connection, with no actor: the listener is not a management caller. */
  externalDatabaseEnabled(runtime:string):boolean {
    const row=this.db.query<{enabled:number},[string]>('SELECT enabled FROM database_external WHERE runtime=?').get(runtime);
    return row?.enabled===1;
  }
  /** External database access for one environment: closed by default, opened by an owner or admin
   * only while direct database access is on, and closed again when that is turned off. */
  externalDatabase(actor:string,environment:string):{runtime:string;enabled:boolean;updatedAt:number|null} {
    const access=this.databaseAccess(actor,environment);
    const row=this.db.query<{enabled:number;updated_at:number},[string]>(
      'SELECT enabled,updated_at FROM database_external WHERE runtime=?').get(access.runtime);
    return {runtime:access.runtime,enabled:row?.enabled===1,updatedAt:row?.updated_at??null};
  }
  setExternalDatabase(actor:string,environment:string,on:boolean) {
    return this.db.transaction(()=>{
      const access=this.databaseAccess(actor,environment);
      if(on&&!(access.desired==='on'&&access.state==='on'))throw new Error('Turn on database access first');
      this.db.query(`INSERT INTO database_external(runtime,enabled,actor,updated_at) VALUES (?,?,?,?)
        ON CONFLICT(runtime) DO UPDATE SET enabled=excluded.enabled,actor=excluded.actor,updated_at=excluded.updated_at`)
        .run(access.runtime,on?1:0,actor,Date.now());
      this.record(actor,on?'database.external_enabled':'database.external_disabled',environment,{});
      return this.externalDatabase(actor,environment);
    }).immediate();
  }
  /** The operator's shell on the server (`sbarbase database-external`): the same row and audit entry as the
   * console, with the actor `local:operator`. `on` undefined only reads. Opening needs database access on. */
  setExternalDatabaseLocal(environment:string,on?:boolean):{runtime:string;enabled:boolean} {
    return this.db.transaction(()=>{
      const job=this.job(environment);
      if(!job||job.state!=='succeeded'||this.runtimeDeleted(job.runtime))throw new Error('Environment is not ready');
      if(on!==undefined) {
        const access=this.db.query<{desired:string;state:string},[string]>('SELECT desired,state FROM database_access WHERE runtime=?').get(job.runtime);
        if(on&&!(access?.desired==='on'&&access.state==='on'))throw new Error('Turn on database access first');
        this.db.query(`INSERT INTO database_external(runtime,enabled,actor,updated_at) VALUES (?,?,?,?)
          ON CONFLICT(runtime) DO UPDATE SET enabled=excluded.enabled,actor=excluded.actor,updated_at=excluded.updated_at`)
          .run(job.runtime,on?1:0,'local:operator',Date.now());
        this.record('local:operator',on?'database.external_enabled':'database.external_disabled',environment,{});
      }
      return {runtime:job.runtime,enabled:this.externalDatabaseEnabled(job.runtime)};
    }).immediate();
  }
  /** The operator's shell on the server (`sbarbase database-password`): a new developer password is a request to
   * apply database access again, as the console's New password is. Needs access already on; actor `local:operator`. */
  requestDatabasePasswordLocal(environment:string):{runtime:string} {
    return this.db.transaction(()=>{
      const job=this.job(environment);
      if(!job||job.state!=='succeeded'||this.runtimeDeleted(job.runtime))throw new Error('Environment is not ready');
      const row=this.db.query<{desired:string;state:string},[string]>('SELECT desired,state FROM database_access WHERE runtime=?').get(job.runtime);
      if(row?.state==='pending')throw new Error('Database access change in progress');
      if(!(row?.desired==='on'))throw new Error('Turn on database access first');
      this.db.query(`UPDATE database_access SET desired='on',state='pending',failure=NULL,actor='local:operator',updated_at=? WHERE runtime=?`).run(Date.now(),job.runtime);
      this.record('local:operator','database.access_requested',environment,{});
      return {runtime:job.runtime};
    }).immediate();
  }
  /** Where a database access change stands, for the shell command waiting on the supervisor. */
  databaseAccessProgressLocal(runtime:string):{state:string;failure:string|null} {
    const row=this.db.query<{state:string;failure:string|null},[string]>('SELECT state,failure FROM database_access WHERE runtime=?').get(runtime);
    return {state:row?.state??'off',failure:row?.failure??null};
  }
  requestDatabaseAccess(actor:string,environment:string,on:boolean):RealtimeState {
    return this.db.transaction(()=>{
      const current=this.databaseAccess(actor,environment);
      if(current.state==='pending')throw new Error('Database access change in progress');
      if(!on)this.db.query('DELETE FROM database_external WHERE runtime=?').run(current.runtime);
      this.db.query(`INSERT INTO database_access(runtime,desired,state,failure,actor,updated_at) VALUES (?,?,'pending',NULL,?,?)
        ON CONFLICT(runtime) DO UPDATE SET desired=excluded.desired,state='pending',failure=NULL,actor=excluded.actor,
        updated_at=excluded.updated_at`).run(current.runtime,on?'on':'off',actor,Date.now());
      this.record(actor,on?'database.access_requested':'database.access_stop_requested',environment,{});
      return this.databaseAccess(actor,environment);
    }).immediate();
  }
  /** The environment's JWT signing secret. A rotation is a request the supervisor applies
   * (lab/realtime.py, lab/durable_runtime.py `rotate_signing`); the secret itself never reaches the catalog. */
  signing(actor:string,environment:string):SigningState {
    this.environmentProject(actor,environment,['owner','admin']);
    const job=this.job(environment);
    if(!job||job.state!=='succeeded'||this.runtimeDeleted(job.runtime))throw new Error('Environment is not ready');
    const row=this.db.query<{state:SigningState['state'];failure:string|null;rotated_at:number|null;updated_at:number},[string]>(
      'SELECT state,failure,rotated_at,updated_at FROM signing_keys WHERE runtime=?').get(job.runtime);
    return {runtime:job.runtime,state:row?.state??'never',failure:row?.failure??null,rotatedAt:row?.rotated_at??null,updatedAt:row?.updated_at??null};
  }
  requestSigningRotation(actor:string,environment:string):SigningState {
    return this.db.transaction(()=>{
      const current=this.signing(actor,environment);
      if(current.state==='pending')throw new Error('Signing key rotation in progress');
      this.db.query(`INSERT INTO signing_keys(runtime,desired,state,failure,actor,updated_at) VALUES (?,'rotate','pending',NULL,?,?)
        ON CONFLICT(runtime) DO UPDATE SET state='pending',failure=NULL,actor=excluded.actor,updated_at=excluded.updated_at`)
        .run(current.runtime,actor,Date.now());
      this.record(actor,'signing.rotation_requested',environment,{});
      return this.signing(actor,environment);
    }).immediate();
  }
  /** Records a deploy or a removal in the audit log. */
  recordFunction(actor:string,environment:string,action:'functions.deployed'|'functions.deleted'|'functions.secrets_changed'|'functions.settings_changed'|'functions.deploy_refused',detail:object) {
    this.environmentProject(actor,environment,['owner','admin']);
    this.record(actor,action,environment,detail);
  }
  /** Records an API key issued or revoked in the audit log; the key itself is never in it. */
  recordApiKey(actor:string,environment:string,action:'keys.created'|'keys.revoked',detail:Record<string,string>) {
    this.environmentProject(actor,environment,['owner','admin']);
    this.record(actor,action,environment,detail);
  }
  runtimeReady(runtime:string):boolean {
    return !!this.stRuntimeReady.get(runtime);
  }
  getProvision(actor:string,environment:string):ProvisionJob {
    this.environmentProject(actor,environment,['owner','admin','viewer']);
    const job=this.job(environment);
    if(!job) throw new Error('No provisioning operation');
    return job;
  }
  /** Worker-only methods. Caller must hold the installation's exclusive worker
   * lock across recovery, claim, external effects and completion. No time-based
   * lease stealing: a slow Docker operation must not overlap another worker.
   */
  recoverProvisioning() {
    this.db.query("UPDATE provision_jobs SET state='queued',claim=NULL WHERE state='running'").run();
  }
  claimProvision():ProvisionJob|null {
    // An idle poll must not take the write lock; the transaction below still re-reads.
    if(!this.db.query("SELECT 1 FROM provision_jobs WHERE state='queued' LIMIT 1").get()) return null;
    return this.db.transaction(()=>{
      const jobs=this.db.query<ProvisionJob,[]>("SELECT * FROM provision_jobs WHERE state='queued' ORDER BY environment").all();
      for(const job of jobs) {
        const env=this.db.query<Environment,[string]>('SELECT * FROM environments WHERE id=?').get(job.environment);
        try {
          if(!env) throw new Error('Forbidden');
          const parent=this.project(job.actor,env.project,['owner','admin']);
          if(parent.organization!==job.organization) throw new Error('Forbidden');
        } catch {
          this.db.query("UPDATE provision_jobs SET state='cancelled' WHERE environment=?").run(job.environment);
          this.record('system','provision.cancelled',job.environment,{});continue;
        }
        const claim=randomUUID();
        this.db.query("UPDATE provision_jobs SET state='running',attempt=attempt+1,claim=? WHERE environment=?")
          .run(claim,job.environment);
        this.record('system','provision.started',job.environment,{attempt:job.attempt+1});
        return {...job,state:'running',attempt:job.attempt+1,claim};
      }
      return null;
    }).immediate();
  }
  finishProvision(environment:string,claim:string,success:boolean,failure:ProvisionFailure='runtime_failed',
    refusalReason?:NotificationReason) {
    if(!['capacity_exceeded','runtime_failed'].includes(failure)) throw new Error('Invalid provisioning failure code');
    if(refusalReason!==undefined&&!NOTIFICATION_REASONS.includes(refusalReason)) throw new Error('Invalid notification reason');
    return this.db.transaction(()=>{
      const result=this.db.query("UPDATE provision_jobs SET state=?,failure=?,claim=NULL WHERE environment=? AND claim=? AND state='running'")
        .run(success?'succeeded':'failed',success?null:failure,environment,claim);
      if(result.changes!==1) throw new Error('Stale provisioning claim');
      this.record('system',success?'provision.succeeded':'provision.failed',environment,success?{}:{failure});
      if(success){this.applyDefaultModes(environment);return;}
      const job=this.job(environment);
      if(!job)return;
      const subject=this.notificationScope(environment,job.organization,job.runtime);
      if(failure==='runtime_failed')
        this.notify('provision.failed','critical','provision.failed|'+environment,subject,'system','runtime_failed',
          {failure,attempt:job.attempt});
      else
        // The coarse exit code is all the child may publish. A coarse refusal keeps its fine
        // reason when the producer recorded it, and says `unrecorded` when none arrived.
        this.notify('provision.capacity_refused','warning','provision.capacity_refused|'+environment,subject,'system',
          refusalReason??'unrecorded',
          {failure,attempt:job.attempt,reason_source:refusalReason?'settlement':'unrecorded'});
    }).immediate();
  }
  /** Worker-only durable outcome settlement. Receipt consumption happens after this commit. */
  applyProvisionReceipt(environment:string,runtime:string,claim:string,attempt:number,exitCode:number,
    refusalReason?:NotificationReason) {
    if(![0,75].includes(exitCode))throw new Error('Unresolved provisioning outcome');
    this.db.transaction(()=>{
      const job=this.job(environment);
      if(!job) {
        // Deleted after this outcome settled: the tombstone keeps exactly that outcome, so a
        // worker that restarts before consuming its receipt settles it again instead of stopping.
        const gone=this.db.query<{environment:string;attempt:number;claim:string|null;exit_code:number|null},[string]>(
          'SELECT environment,attempt,claim,exit_code FROM deleted_runtimes WHERE runtime=?').get(runtime);
        if(gone&&gone.environment===environment&&gone.attempt===attempt&&gone.claim===claim&&gone.exit_code===exitCode)return;
        throw new Error('Provisioning receipt mismatch');
      }
      if(job.runtime!==runtime||job.attempt<attempt)throw new Error('Provisioning receipt mismatch');
      const success=exitCode===0;
      const prior=this.db.query<{runtime:string;claim:string;exit_code:number},[string,number]>(
        'SELECT runtime,claim,exit_code FROM provision_effect_results WHERE environment=? AND attempt=?').get(environment,attempt);
      if(prior) {
        if(prior.runtime!==runtime||prior.claim!==claim||prior.exit_code!==exitCode)throw new Error('Provisioning receipt mismatch');
        return;
      }
      if(job.attempt!==attempt||job.state!=='running'||job.claim!==claim)throw new Error('Provisioning receipt mismatch');
      this.finishProvision(environment,claim,success,'capacity_exceeded',refusalReason);
      this.db.query('INSERT INTO provision_effect_results(environment,attempt,runtime,claim,exit_code) VALUES (?,?,?,?,?)')
        .run(environment,attempt,runtime,claim,exitCode);
    }).immediate();
  }
  /** Fresh worker/effect/operation ownership and preflight proof are required by the caller. */
  recoverPreflightReceipt(environment:string,runtime:string,claim:string,attempt:number,token:string):'requeued'|'failed' {
    return this.db.transaction(()=>{
      const job=this.job(environment);
      if(!job) {
        // Deleted after this decision committed: answer the recorded decision, and only for
        // exactly that receipt, so a worker restarting before it consumed the receipt goes on.
        const gone=this.db.query<{environment:string;attempt:number;claim:string|null;receipt_token:string|null;decision:string|null},[string]>(
          'SELECT environment,attempt,claim,receipt_token,decision FROM deleted_runtimes WHERE runtime=?').get(runtime);
        if(gone&&gone.environment===environment&&gone.attempt===attempt&&gone.claim===claim&&gone.receipt_token===token&&gone.decision)
          return gone.decision==='retry'?'requeued':'failed';
        throw new Error('Preflight receipt mismatch');
      }
      if(job.runtime!==runtime||job.attempt<attempt)throw new Error('Preflight receipt mismatch');
      const prior=this.db.query<{runtime:string;claim:string;receipt_token:string;decision:string},[string,number]>(
        'SELECT runtime,claim,receipt_token,decision FROM provision_recovery_decisions WHERE environment=? AND attempt=?').get(environment,attempt);
      if(prior) {
        if(prior.runtime!==runtime||prior.claim!==claim||prior.receipt_token!==token)throw new Error('Preflight receipt mismatch');
        return prior.decision==='retry'?'requeued':'failed';
      }
      if(job.state!=='running'||job.attempt!==attempt||job.claim!==claim)throw new Error('Preflight receipt mismatch');
      const retries=this.db.query<{n:number},[string]>(
        "SELECT count(*) n FROM provision_recovery_decisions WHERE environment=? AND decision='retry'").get(environment)!.n;
      const retry=retries<2;
      this.db.query('UPDATE provision_jobs SET state=?,claim=NULL,failure=? WHERE environment=?')
        .run(retry?'queued':'failed',retry?null:'runtime_failed',environment);
      this.db.query('INSERT INTO provision_recovery_decisions VALUES (?,?,?,?,?,?)')
        .run(environment,attempt,runtime,claim,token,retry?'retry':'failed');
      this.record('system',retry?'provision.preflight_requeued':'provision.preflight_retry_limit',environment,{attempt});
      if(!retry)
        // The retry limit is exactly the case the operator must hear about.
        this.notify('provision.retry_limit','critical','provision.retry_limit|'+environment,
          this.notificationScope(environment,job.organization,job.runtime),'system','retry_limit',
          {attempt,reason_source:'settlement'});
      return retry?'requeued':'failed';
    }).immediate();
  }
  retryProvision(actor:string,environment:string) {
    this.db.transaction(()=>{
      const parent=this.environmentProject(actor,environment,['owner','admin']);
      this.requireEnvironmentCapacity();
      const result=this.db.query("UPDATE provision_jobs SET state='queued',actor=?,organization=?,claim=NULL,failure=NULL WHERE environment=? AND state IN ('failed','cancelled')")
        .run(actor,parent.organization,environment);
      if(result.changes!==1) throw new Error('Operation is not retryable');
      this.record(actor,'provision.retried',environment,{});
      const job=this.job(environment);
      if(job)
        this.notify('provision.retried','info','provision.retried|'+environment,
          this.notificationScope(environment,parent.organization,job.runtime),actor,'retry_requested',
          {attempt:job.attempt,reason_source:'settlement'});
    }).immediate();
  }
  /** Moves a project to another organization. Requires owner authority in both. Ids and
   * runtimes stay, so nothing is renamed or copied. Returns the environments whose queued
   * provisioning it cancelled and the runtimes whose API keys must be revoked. The management
   * route supplies synchronous revocation before this transaction commits, so a key failure
   * rolls the catalog changes back. Previously revoked keys stay revoked in their own store.
   * Trusted callers without a callback must revoke the returned runtimes themselves.
   * The JWT signing key and direct database password are not rotated here
   * (docs/engineering/CONTROL-PLANE.md). */
  transferProject(actor:string,project:string,destination:string,revokeRuntime?:(runtime:string)=>void):{cancelled:string[];runtimes:string[]} {
    return this.db.transaction(()=>{
      const source=this.project(actor,project,['owner']);
      this.require(actor,destination,['owner']);
      if(this.db.query(`SELECT 1 FROM environment_lifecycle l JOIN environments e ON e.id=l.environment
        WHERE e.project=? AND l.state!='active' LIMIT 1`).get(project))throw new Error('Lifecycle operation is active');
      if(source.organization===destination) return {cancelled:[],runtimes:[]};
      this.unusedProjectName(destination,source.name,project);
      const active=this.db.query<{n:number},[string]>("SELECT count(*) n FROM provision_jobs j JOIN environments e ON e.id=j.environment WHERE e.project=? AND j.state='running'").get(project);
      if(active?.n) throw new Error('Provisioning is active');
      this.db.query('UPDATE projects SET organization=? WHERE id=?').run(destination,project);
      // A queued job carries the requester's authority in the source organization, so the
      // move cancels it here, visibly, instead of leaving the claim to find the mismatch. Every
      // job of the project then names the destination, so later events reach the new owners.
      // The move is recorded first, so everything it causes follows it in the audit sequence.
      this.record(actor,'project.ownership_changed',project,{from:source.organization,to:destination});
      const queued=this.db.query<{environment:string},[string]>(
        "SELECT j.environment environment FROM provision_jobs j JOIN environments e ON e.id=j.environment WHERE e.project=? AND j.state='queued'").all(project);
      for(const job of queued) {
        this.db.query("UPDATE provision_jobs SET state='cancelled',claim=NULL WHERE environment=?").run(job.environment);
        this.record('system','provision.cancelled',job.environment,{reason:'project_transferred'});
      }
      this.db.query('UPDATE provision_jobs SET organization=? WHERE environment IN (SELECT id FROM environments WHERE project=?)')
        .run(destination,project);
      this.notify('project.ownership_changed','critical','project.ownership_changed|'+project,
        {organization:source.organization,project},actor,'ownership_changed',
        {from:source.organization,to:destination});
      // People of the source organization may hold these runtimes' keys. Revocation must
      // finish before ownership commits; every refusal above happens before touching keys.
      const runtimes=this.db.query<{runtime:string},[string]>(
        'SELECT j.runtime runtime FROM provision_jobs j JOIN environments e ON e.id=j.environment WHERE e.project=? ORDER BY j.runtime').all(project);
      const runtimeIds=runtimes.map(row=>row.runtime);
      if(revokeRuntime)for(const runtime of runtimeIds)revokeRuntime(runtime);
      return {cancelled:queued.map(job=>job.environment),runtimes:runtimeIds};
    }).immediate();
  }
  /** Owners rename their organization. Organization names are not unique. */
  renameOrganization(actor:string,organization:string,name:string) {
    const title=this.name(name);
    this.db.transaction(()=>{
      this.require(actor,organization,['owner']);
      this.db.query('UPDATE organizations SET name=? WHERE id=?').run(title,organization);
      this.record(actor,'organization.renamed',organization,{});
    }).immediate();
  }
  /** Owners delete an empty organization: no project may remain, so nothing it owned is lost.
   * The organization created at bootstrap runs the installation and is never deleted. Its
   * memberships and pending invitations go with it; the audit rows stay. */
  deleteOrganization(actor:string,organization:string) {
    this.db.transaction(()=>{
      this.require(actor,organization,['owner']);
      if(this.installationBootstrap()?.organization===organization)throw new Error('Installation organization cannot be deleted');
      if(this.db.query('SELECT 1 FROM projects WHERE organization=? LIMIT 1').get(organization))throw new Error('Organization has projects');
      this.record(actor,'organization.deleted',organization,{});
      this.db.query('DELETE FROM invitations WHERE organization=?').run(organization);
      this.db.query('DELETE FROM memberships WHERE organization=?').run(organization);
      this.db.query('DELETE FROM organizations WHERE id=?').run(organization);
    }).immediate();
  }
  /** Owners and admins rename a project, as they create one; the name stays unique in its organization. */
  renameProject(actor:string,project:string,name:string) {
    const title=this.name(name);
    this.db.transaction(()=>{
      const current=this.project(actor,project,['owner','admin']);
      this.unusedProjectName(current.organization,title,project);
      this.db.query('UPDATE projects SET name=? WHERE id=?').run(title,project);
      this.record(actor,'project.renamed',project,{});
    }).immediate();
  }
  /** Empty projects are removed. Projects holding completed retained lifecycle rows are archived;
   * resource inventories, authorizations, keys and environment receipts are never removed here. */
  deleteProject(actor:string,project:string):{retained:boolean;organization:string} {
    return this.db.transaction(()=>{
      const current=this.project(actor,project,['owner'],true);
      const children=this.db.query<{state:string|null;failure:string|null;runtime:string|null},[string]>(`SELECT l.state,l.failure,j.runtime
        FROM environments e LEFT JOIN environment_lifecycle l ON l.environment=e.id
        LEFT JOIN provision_jobs j ON j.environment=e.id WHERE e.project=?`).all(project);
      if(children.length){
        if(children.some(child=>!['deleted','purged'].includes(child.state??'')||child.failure))throw new Error('Project has environments');
        if(this.schemaVersion()<10)throw new Error('Project archive migration unavailable');
        for(const child of children)if(child.runtime)this.assertLifecycleRuntimeUnheld(child.runtime);
        const saved=this.db.query('INSERT OR IGNORE INTO project_archives(project,archived_at,actor) VALUES (?,?,?)').run(project,Date.now(),actor);
        if(saved.changes)this.record(actor,'project.archived',project,{retained_environments:children.length});
        return {retained:true,organization:current.organization};
      }
      this.db.query('DELETE FROM projects WHERE id=?').run(project);
      this.record(actor,'project.deleted',current.organization,{});
      return {retained:false,organization:current.organization};
    }).immediate();
  }
  listArchivedProjects(actor:string,organization:string):ArchivedProject[] {
    this.require(actor,organization,['owner','admin']);
    return this.db.query<ArchivedProject,[string]>(`SELECT p.*,a.archived_at,
      (SELECT count(*) FROM environments e WHERE e.project=p.id) AS retained_environments
      FROM projects p JOIN project_archives a ON a.project=p.id WHERE p.organization=?
      ORDER BY a.archived_at DESC,p.id`).all(organization);
  }
  /** Restore visibility only. Each retained environment still needs its own native restoration. */
  restoreProject(actor:string,project:string):Project {
    return this.db.transaction(()=>{
      const current=this.project(actor,project,['owner'],true);
      this.unarchiveProject(actor,project);
      return current;
    }).immediate();
  }
  private unarchiveProject(actor:string,project:string):void {
    if(this.db.query('DELETE FROM project_archives WHERE project=?').run(project).changes)
      this.record(actor,'project.restored',project,{});
  }
  /** Owners and admins rename an environment; the name stays unique in its project. */
  renameEnvironment(actor:string,environment:string,name:string) {
    const title=this.name(name);
    this.db.transaction(()=>{
      const project=this.environmentProject(actor,environment,['owner','admin']);
      const clash=this.db.query<{id:string},[string,string]>('SELECT id FROM environments WHERE project=? AND name=?').get(project.id,title);
      if(clash&&clash.id!==environment)throw new Error('Name already used');
      this.db.query('UPDATE environments SET name=? WHERE id=?').run(title,environment);
      this.record(actor,'environment.renamed',environment,{});
    }).immediate();
  }
  /** The refusals deleteEnvironment makes before it records anything, without recording. Returns whether an ownership
   * inventory still has to be derived: none is recorded, or the one recorded is of the durable runtime and is checked again. */
  deletionPreflight(actor:string,environment:string):{runtime:string;enroll:boolean} {
    this.retainedProject(actor,environment,['owner']);
    const job=this.job(environment);
    if(!job)throw new Error('No provisioning operation');
    this.assertLifecycleRuntimeUnheld(job.runtime);
    const current=this.lifecycleRow(environment);
    if(current&&current.state!=='active')return {runtime:job.runtime,enroll:false};
    if(['queued','running'].includes(job.state))throw new Error('Provisioning is active');
    if(this.runtimeServicesActive(job.runtime))throw new Error('Environment services are still on');
    return {runtime:job.runtime,enroll:!current?.resources.length||current.coverage===DURABLE_COVERAGE};
  }
  /** Before a delete: derive the exact inventory of an environment of the durable runtime from its durable state and
   * record it, or refuse with a precise reason (InventoryRefusal) and change nothing. A no-op where no deriver is installed. */
  async prepareDeletion(actor:string,environment:string):Promise<void> {
    const pre=this.deletionPreflight(actor,environment);
    if(!pre.enroll||!this.durableInventory)return;
    const installation=this.installationBootstrap()?.organization;
    if(!installation)throw new InventoryRefusal('installation_unrecorded');
    let resources:LifecycleResource[];
    try{resources=await this.durableInventory(pre.runtime,installation);}
    catch(error){throw error instanceof InventoryRefusal?error:new InventoryRefusal('observation_unavailable');}
    try{this.registerDurableInventory(pre.runtime,resources);}
    catch(error){throw error instanceof Error&&error.message==='Invalid ownership inventory'?new InventoryRefusal('inventory_invalid'):error;}
  }
  /** The exact inventory of a durable runtime environment, recorded at provisioning and checked again at deletion.
   * It may be replaced while the environment is active (an optional container can appear); never during an operation. */
  registerDurableInventory(runtime:string,resources:LifecycleResource[]):void {
    validateLifecycleCoverage(runtime,resources,DURABLE_COVERAGE);
    this.db.transaction(()=>{
      this.assertLifecycleRuntimeUnheld(runtime);
      const job=this.db.query<ProvisionJob,[string]>('SELECT * FROM provision_jobs WHERE runtime=?').get(runtime);
      if(!job)throw new Error('Runtime unavailable');
      const row=this.lifecycleRow(job.environment),inventory=JSON.stringify(resources);
      if(row&&row.state!=='active')throw new Error('Lifecycle operation is active');
      if(row?.inventory&&row.coverage!==DURABLE_COVERAGE)throw new Error('Ownership inventory is immutable');
      if(row?.inventory===inventory)return;
      this.db.query(`INSERT INTO environment_lifecycle(environment,runtime,state,epoch,operation,inventory,coverage)
        VALUES (?,?,'active',0,?,?,?) ON CONFLICT(environment) DO UPDATE SET inventory=excluded.inventory,coverage=excluded.coverage`)
        .run(job.environment,runtime,randomUUID(),inventory,DURABLE_COVERAGE);
      this.record('system:lifecycle',row?.inventory?'lifecycle.resources_refreshed':'lifecycle.resources_enrolled',job.environment,{runtime,resources:resources.length,coverage:DURABLE_COVERAGE});
    }).immediate();
  }
  /** For a deletion: asks every optional service of the environment that is on to turn off, so the owner does not have to
   * find and stop each one first. Returns true while any service is still on or changing (the deletion has to wait for
   * the supervisor), false when the environment can be deleted now. Records only requests the owner could make by hand. */
  turnOffServicesForDeletion(actor:string,environment:string):boolean {
    this.retainedProject(actor,environment,['owner']);
    const job=this.job(environment);
    if(!job||job.state!=='succeeded'||this.runtimeDeleted(job.runtime)||!this.runtimeServicesActive(job.runtime))return false;
    const ask=(run:()=>unknown)=>{try{run();}catch{/* one already changing is waited for, not asked twice */}};
    if(this.studio(actor,environment).desired==='running')ask(()=>this.requestStudio(actor,environment,'stopped'));
    for(const [read,request] of [[this.realtime,this.requestRealtime],[this.functions,this.requestFunctions],[this.scheduledJobs,this.requestScheduledJobs],[this.databaseAccess,this.requestDatabaseAccess]] as const) {
      const current=read.call(this,actor,environment);
      if(current.desired==='on'&&current.state!=='pending')ask(()=>request.call(this,actor,environment,false));
    }
    return true;
  }
  /** Retain hierarchy, settings and receipts while revoking all runtime access immediately. */
  deleteEnvironment(actor:string,environment:string):{runtime:string|null} {
    return this.db.transaction(()=>{
      const project=this.retainedProject(actor,environment,['owner']);
      const job=this.job(environment);
      if(job)this.assertLifecycleRuntimeUnheld(job.runtime);
      const current=this.lifecycleRow(environment);
      if(current&&current.state!=='active')return {runtime:job?.runtime??null};
      if(job&&['queued','running'].includes(job.state))throw new Error('Provisioning is active');
      if(job&&this.runtimeServicesActive(job.runtime))throw new Error('Environment services are still on');
      if(!job)throw new Error('No provisioning operation');
      if(!current?.resources.length)throw new Error('Exact ownership inventory unavailable');
      validateLifecycleCoverage(job.runtime,current.resources,current.coverage);
      if(!Number.isSafeInteger((current.epoch??0)+1))throw new Error('Runtime epoch exhausted');
      const at=Date.now(),epoch=(current?.epoch??0)+1,operation=randomUUID();
      this.db.query(`INSERT INTO environment_lifecycle(environment,runtime,state,epoch,deleted_at,retain_until,operation,actor,management_epoch)
        VALUES (?,?,'deleting',?,?,?,?,?,?) ON CONFLICT(environment) DO UPDATE SET state='deleting',epoch=excluded.epoch,
        deleted_at=excluded.deleted_at,retain_until=excluded.retain_until,operation=excluded.operation,failure=NULL,recovery_receipt=NULL,actor=excluded.actor,management_epoch=excluded.management_epoch`)
        .run(environment,job.runtime,epoch,at,at+RETENTION_MS,operation,actor,this.managementSecurity.epoch(actor));
      this.captureLifecycleAuthorization(this.lifecycleRow(environment)!);
      this.record(actor,'environment.deleted',project.id,{environment,runtime:job.runtime,epoch,retain_until:at+RETENTION_MS});
      return {runtime:job.runtime};
    }).immediate();
  }
  private retainedProject(actor:string,environment:string,roles:MembershipRole[]):Project {
    const row=this.db.query<Environment,[string]>('SELECT * FROM environments WHERE id=?').get(environment);
    if(!row)throw new Error('Forbidden');
    return this.project(actor,row.project,roles,true);
  }
  private lifecycleRow(environment:string):LifecycleOperation|null {
    const row=this.db.query<any,[string]>('SELECT * FROM environment_lifecycle WHERE environment=?').get(environment);
    if(!row)return null;
    return {...row,resources:row.inventory?JSON.parse(row.inventory):[],effects:this.db.query<any,[string]>(
      'SELECT resource,state,outcome,reclaimed_bytes FROM lifecycle_effects WHERE operation=?').all(row.operation)};
  }
  runtimeEpoch(runtime:string):number {
    return this.stRuntimeEpoch.get(runtime)?.epoch??0;
  }
  /** One read for the gateway's per-request admission (src/gateway/managed.ts): provision
   * readiness, the lifecycle fence with its epoch (when the runtime is not ready, deleted
   * splits the revoked-key answer from the unknown-environment one) and the raw routing
   * row. The routing fields come out unvalidated: the gateway builds them through
   * runtimeRoutingFrom only after it has authorized the caller, because a malformed or
   * native-dedicated placement must not be parsed, refused or disclosed before a key
   * check. Every call executes the statement against committed state; nothing is carried
   * across calls. */
  runtimeAdmission(runtime:string):{ready:boolean;deleted:boolean;epoch:number;
    revision:number|null;maintenance:number|null;placement:string|null} {
    const row=this.stAdmission.get(runtime)!;
    const ready=row.provision==='succeeded'&&(row.lifecycle_state===null||row.lifecycle_state==='active');
    return {ready,deleted:row.deleted!==null||(row.lifecycle_state!==null&&row.lifecycle_state!=='active'),
      epoch:row.epoch??0,revision:row.revision,maintenance:row.maintenance,placement:row.placement};
  }
  /** One read for the gateway's between-chunks guard: the two values a runtime change can
   * move between two chunks (provision readiness and the epoch; deleting or restoring an
   * environment is what revokes its keys). Same semantics as runtimeReady plus runtimeEpoch,
   * in one statement. Every call executes against committed state. */
  runtimeGeneration(runtime:string):{ready:boolean;epoch:number} {
    const row=this.stGeneration.get(runtime)!;
    return {ready:row.provision==='succeeded'&&(row.lifecycle_state===null||row.lifecycle_state==='active'),
      epoch:row.epoch??0};
  }
  lifecycle(actor:string,environment:string):LifecycleOperation|null {
    this.retainedProject(actor,environment,['owner','admin']);
    return this.lifecycleRow(environment);
  }
  retainedEnvironments(actor:string,project:string):LifecycleOperation[] {
    this.project(actor,project,['owner','admin'],true);
    return this.db.query<{environment:string},[string]>(`SELECT l.environment FROM environment_lifecycle l
      JOIN environments e ON e.id=l.environment WHERE e.project=? AND l.state!='active' ORDER BY l.environment`).all(project)
      .map(row=>this.lifecycleRow(row.environment)!);
  }
  /** Trusted enrollment only, after the adapter verifies every positive ownership identity. */
  registerLifecycleResources(runtime:string,resources:LifecycleResource[],coverage:string):void {
    validateLifecycleCoverage(runtime,resources,coverage);
    this.db.transaction(()=>{
      this.assertLifecycleRuntimeUnheld(runtime);
      const job=this.db.query<ProvisionJob,[string]>('SELECT * FROM provision_jobs WHERE runtime=?').get(runtime);
      if(!job)throw new Error('Runtime unavailable');
      const row=this.lifecycleRow(job.environment),inventory=JSON.stringify(resources);
      if(row?.inventory&&(row.inventory!==inventory||row.coverage!==coverage))throw new Error('Ownership inventory is immutable');
      if(row&&!['active','deleting','deleted'].includes(row.state))throw new Error('Lifecycle operation is active');
      this.db.query(`INSERT INTO environment_lifecycle(environment,runtime,state,epoch,operation,inventory,coverage)
        VALUES (?,?,'active',0,?,?,?) ON CONFLICT(environment) DO UPDATE SET inventory=excluded.inventory,coverage=excluded.coverage`)
        .run(job.environment,runtime,randomUUID(),inventory,coverage);
      this.record('system:lifecycle','lifecycle.resources_enrolled',job.environment,{runtime,resources:resources.length,coverage});
    }).immediate();
  }
  restoreEnvironment(actor:string,environment:string,operation:string):LifecycleOperation {
    return this.requestLifecycle(actor,environment,operation,'restoring');
  }
  purgeEnvironment(actor:string,environment:string,operation:string):LifecycleOperation {
    return this.requestLifecycle(actor,environment,operation,'purging');
  }
  private requestLifecycle(actor:string,environment:string,operation:string,state:'restoring'|'purging'):LifecycleOperation {
    if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(operation))throw new Error('Invalid lifecycle operation');
    return this.db.transaction(()=>{
      this.retainedProject(actor,environment,['owner']);
      const row=this.lifecycleRow(environment);
      if(row)this.assertLifecycleRuntimeUnheld(row.runtime);
      if(row?.operation===operation&&(row.state===state||state==='restoring'&&row.state==='active'||state==='purging'&&row.state==='purged'))return row;
      if(this.db.query(`SELECT 1 FROM environment_lifecycle WHERE operation=?
        UNION ALL SELECT 1 FROM lifecycle_effects WHERE operation=? LIMIT 1`).get(operation,operation))
        throw new Error('Lifecycle operation identity was already used');
      if(!row||row.state!=='deleted')throw new Error('Lifecycle operation is active');
      if(!row.resources.length)throw new Error('Exact ownership inventory unavailable');
      if(state==='purging'&&row.coverage===DURABLE_COVERAGE)throw new Error('Shared writer isolation unavailable');
      validateLifecycleCoverage(row.runtime,row.resources,row.coverage);
      if(state==='restoring'&&Date.now()>=row.retain_until!)throw new Error('Retention has expired');
      let receipt:string|null=null;
      if(state==='purging') {
        if(!this.installationOperator(actor))throw new Error('Forbidden');
        if(Date.now()<row.retain_until!)throw new Error('Retention has not expired');
        receipt=this.lifecycleAdmission?.(this.lifecycleBinding(row),row.resources)??null;
        if(!receipt)throw new Error('Complete recovery proof unavailable');
      }
      this.db.query('UPDATE environment_lifecycle SET state=?,operation=?,failure=NULL,recovery_receipt=?,actor=?,management_epoch=? WHERE environment=?')
        .run(state,operation,receipt,actor,this.managementSecurity.epoch(actor),environment);
      this.captureLifecycleAuthorization(this.lifecycleRow(environment)!);
      if(state==='restoring')this.unarchiveProject(actor,this.retainedProject(actor,environment,['owner']).id);
      this.record(actor,'lifecycle.'+state+'_requested',environment,{runtime:row.runtime,epoch:row.epoch,operation});
      return this.lifecycleRow(environment)!;
    }).immediate();
  }
  private assertLifecycleRuntimeUnheld(runtime:string):void {
    // Operative SB06 owns this table on the same Catalog connection.
    if(this.db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='transfer_runtime_guards'").get()&&
      this.db.query('SELECT 1 FROM transfer_runtime_guards WHERE runtime=?').get(runtime))throw new Error('Lifecycle authority revoked');
  }
  private captureLifecycleAuthorization(row:LifecycleOperation):void {
    const digest=captureLifecycleAuthorization(this,row);
    if(digest)this.db.query('INSERT INTO lifecycle_authorizations(operation,original_digest,current_digest,original_identity,current_identity) VALUES (?,?,?,?,?)').run(row.operation,digest.digest,digest.digest,digest.identity,digest.identity);
    requireLifecycleAuthorization(this,row);
  }
  resumeLifecycleOperation(actor:string,environment:string,operation:string):LifecycleOperation {
    return this.db.transaction(()=>{
      this.retainedProject(actor,environment,['owner']);const row=this.lifecycleRow(environment);
      if(!row||row.operation!==operation||!['deleting','restoring','purging'].includes(row.state))throw new Error('Stale lifecycle operation');
      this.assertLifecycleOwner(actor,environment,row.state);
      const digest=captureLifecycleAuthorization(this,row,true);if(!digest)throw new Error('Lifecycle authority revoked');
      if(!this.lifecycleAuthorizationDigest(operation))throw new Error('Lifecycle original authorization unavailable');
      this.db.query('UPDATE lifecycle_authorizations SET current_digest=?,current_identity=? WHERE operation=?').run(digest.digest,digest.identity,operation);
      requireLifecycleAuthorization(this,row);
      this.record(actor,'lifecycle.authorization_renewed',environment,{operation,epoch:row.epoch});return row;
    }).immediate();
  }
  lifecycleAuthorizationOperation(operation:string):LifecycleOperation|null {
    const row=this.db.query<{environment:string},[string]>('SELECT environment FROM environment_lifecycle WHERE operation=?').get(operation);
    return row?this.lifecycleRow(row.environment):null;
  }
  lifecycleAuthorizationIdentity(operation:string):string|null {
    return this.db.query<{current_identity:string},[string]>('SELECT current_identity FROM lifecycle_authorizations WHERE operation=?').get(operation)?.current_identity??null;
  }
  lifecycleAuthorizationDigest(operation:string):string|null {
    return this.db.query<{current_digest:string},[string]>('SELECT current_digest FROM lifecycle_authorizations WHERE operation=?').get(operation)?.current_digest??null;
  }
  assertLifecycleOwner(actor:string,environment:string,state:string):void {
    this.retainedProject(actor,environment,['owner']);
    if(state==='purging'&&!this.installationOperator(actor))throw new Error('Lifecycle authority revoked');
  }
  lifecycleBinding(row:LifecycleOperation) {
    const routing=this.runtimeRouting(row.runtime);
    return {environment:row.environment,runtime:row.runtime,epoch:row.epoch,coverage:row.coverage,placement:resolveRuntimePlacement(row.runtime,routing).profile,
      inventoryDigest:inventoryDigest(row.resources),placementDigest:placementDigest(routing)};
  }
  /** `durable` selects the operations of the durable runtime, `other` all the rest: each worker takes only its own. */
  nextLifecycleOperation(scope?:'durable'|'other'):LifecycleOperation|null {
    const filter=scope==='durable'?`AND coverage='${DURABLE_COVERAGE}'`:scope==='other'?`AND COALESCE(coverage,'')!='${DURABLE_COVERAGE}'`:'';
    const row=this.db.query<{environment:string},[]>(`SELECT environment FROM environment_lifecycle WHERE state IN ('deleting','restoring','purging') ${filter} ORDER BY environment LIMIT 1`).get();
    return row?this.lifecycleRow(row.environment):null;
  }
  assertLifecycleOperation(row:LifecycleOperation):void {
    this.assertLifecycleRuntimeUnheld(row.runtime);
    const current=this.lifecycleRow(row.environment);
    if(!current||current.operation!==row.operation||current.epoch!==row.epoch||current.state!==row.state||current.inventory!==row.inventory||current.coverage!==row.coverage||current.actor!==row.actor||current.management_epoch!==row.management_epoch)
      throw new Error('Stale lifecycle operation');
    validateLifecycleCoverage(row.runtime,row.resources,row.coverage);
    requireLifecycleAuthorization(this,row);
    if(!this.lifecycleAuthorizationDigest(row.operation)){
      if(!row.actor||row.management_epoch!==this.managementSecurity.epoch(row.actor))throw new Error('Lifecycle authority revoked');
      try{this.assertLifecycleOwner(row.actor,row.environment,row.state);}catch{throw new Error('Lifecycle authority revoked');}
    }
    if(row.state==='purging'&&(!row.recovery_receipt||this.lifecycleAdmission?.(this.lifecycleBinding(row),row.resources)!==row.recovery_receipt))
      throw new Error('Complete recovery proof unavailable');
    requireLifecycleAuthorization(this,row);
  }
  lifecycleEffect(row:LifecycleOperation,resource:string,outcome?:string,reclaimedBytes=0):void {
    this.db.transaction(()=>{
      this.assertLifecycleOperation(row);
      if(!row.resources.some(item=>item.resource===resource))throw new Error('Unknown lifecycle resource');
      if(!Number.isSafeInteger(reclaimedBytes)||reclaimedBytes<0)throw new Error('Invalid reclaimed bytes');
      requireLifecycleAuthorization(this,row);
      this.db.query(`INSERT INTO lifecycle_effects(operation,resource,state,outcome,reclaimed_bytes) VALUES (?,?,?,?,?)
        ON CONFLICT(operation,resource) DO UPDATE SET state=excluded.state,outcome=excluded.outcome,
        reclaimed_bytes=CASE WHEN excluded.state='pending' THEN lifecycle_effects.reclaimed_bytes ELSE excluded.reclaimed_bytes END`)
        .run(row.operation,resource,outcome?'done':'pending',outcome??null,reclaimedBytes);
      if(outcome)this.record('system:lifecycle','lifecycle.resource_'+outcome,row.environment,{operation:row.operation,resource,reclaimedBytes});
    }).immediate();
  }
  blockLifecycle(row:LifecycleOperation,reason:string):void {
    const current=this.lifecycleRow(row.environment);
    if(!current||current.operation!==row.operation||current.epoch!==row.epoch||current.state!==row.state)throw new Error('Stale lifecycle operation');
    this.db.query('UPDATE environment_lifecycle SET failure=? WHERE environment=?').run(reason,row.environment);
    this.record('system:lifecycle','lifecycle.blocked',row.environment,{operation:row.operation,epoch:row.epoch});
  }
  finishLifecycle(row:LifecycleOperation,failure?:string):void {
    this.db.transaction(()=>{
      this.assertLifecycleOperation(row);
      const effects=this.lifecycleRow(row.environment)!.effects;
      if(!failure&&(!row.resources.length||row.resources.some(item=>!effects.some(effect=>effect.resource===item.resource&&effect.state==='done'))))
        throw new Error('Lifecycle effects are incomplete');
      const state:LifecycleState=failure?row.state:row.state==='deleting'?'deleted':row.state==='restoring'?'active':'purged';
      requireLifecycleAuthorization(this,row);
      this.db.query('UPDATE environment_lifecycle SET state=?,failure=?,retain_until=CASE WHEN ? THEN max(retain_until,?) ELSE retain_until END WHERE environment=?')
        .run(state,failure??null,state==='deleted'&&!failure?1:0,Date.now()+RETENTION_MS,row.environment);
      this.record('system:lifecycle',failure?'lifecycle.blocked':'lifecycle.'+state,row.environment,{operation:row.operation,epoch:row.epoch});
    }).immediate();
  }
  private runtimeServicesActive(runtime:string):boolean {
    const on=(table:string)=>!!this.db.query(`SELECT 1 FROM ${table} WHERE runtime=? AND (desired='on' OR state IN ('pending','on'))`).get(runtime);
    return on('realtime_settings')||on('functions_settings')||on('database_access')||on('scheduled_jobs')||
      !!this.db.query("SELECT 1 FROM studio_sessions WHERE runtime=? AND (desired='running' OR state IN ('starting','running'))").get(runtime)||
      !!this.db.query("SELECT 1 FROM auth_settings WHERE runtime=? AND state='pending'").get(runtime)||
      !!this.db.query("SELECT 1 FROM data_api_settings WHERE runtime=? AND state='pending'").get(runtime)||
      !!this.db.query("SELECT 1 FROM signing_keys WHERE runtime=? AND state='pending'").get(runtime)||
      !!this.db.query('SELECT 1 FROM runtime_routing WHERE runtime=? AND maintenance=1').get(runtime);
  }
  /** A runtime whose environment was deleted: the gateway answers it like a revoked key. */
  runtimeDeleted(runtime:string):boolean {
    return !!this.stRuntimeDeleted.get(runtime,runtime);
  }
  /** Re-links an environment restored from a backup of another installation to its recorded
   * organization and project, keeping every recorded id and the runtime id, and queues its
   * provisioning so the worker builds an empty runtime of that name for the backup to fill
   * (docs/guides/backup-and-restore.md). Installation operators only. Conservative on purpose:
   * - an organization is matched by id only. When the id is absent it is created with the
   *   recorded name and the caller as its owner, but an organization with the same name and
   *   another id refuses: nothing is ever attached by name. When the id exists the caller must
   *   be one of its owners.
   * - a project id that exists must belong to that organization; an absent one is created,
   *   unless its name is already used in that organization.
   * - an environment id that exists must already be this project's, with this runtime, and is
   *   then left as it is; an absent one is created, unless its name is used in the project.
   * - a runtime id used by another environment, or by one deleted here, refuses.
   * Memberships are not carried: actor ids belong to the other installation's sign-in realm.
   * Every refusal changes nothing. */
  relinkEnvironment(actor:string,ownership:Ownership,runtime:string):RelinkResult {
    const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
    if(typeof runtime!=='string'||!/^e_[a-f0-9]{24}$/.test(runtime))throw new Error('Invalid runtime');
    for(const level of ['organization','project','environment'] as const)
      if(!ownership?.[level]||typeof ownership[level].id!=='string'||!UUID.test(ownership[level].id))throw new Error('Invalid ownership');
    const names={organization:this.name(ownership.organization.name),project:this.name(ownership.project.name),
      environment:this.name(ownership.environment.name)};
    const organization=ownership.organization.id,project=ownership.project.id,environment=ownership.environment.id;
    return this.db.transaction(()=>{
      if(!this.installationOperator(actor))throw new Error('Forbidden');
      if(this.runtimeDeleted(runtime))throw new Error('Runtime was deleted here');
      const created={organization:false,project:false,environment:false};
      if(this.db.query('SELECT 1 FROM organizations WHERE id=?').get(organization))this.require(actor,organization,['owner']);
      else {
        if(this.db.query('SELECT 1 FROM organizations WHERE name=?').get(names.organization))
          throw new Error('Organization name belongs to another organization');
        this.db.query('INSERT INTO organizations VALUES (?,?)').run(organization,names.organization);
        this.db.query('INSERT INTO memberships VALUES (?,?,?)').run(organization,actor,'owner');
        this.record(actor,'organization.created',organization,{relinked:true});
        created.organization=true;
      }
      const existingProject=this.db.query<Project,[string]>('SELECT * FROM projects WHERE id=?').get(project);
      if(existingProject) {
        if(existingProject.organization!==organization)throw new Error('Project belongs to another organization');
        this.project(actor,project,['owner']);
      } else {
        this.unusedProjectName(organization,names.project);
        this.db.query('INSERT INTO projects VALUES (?,?,?)').run(project,organization,names.project);
        this.record(actor,'project.created',project,{relinked:true});
        created.project=true;
      }
      const existingEnvironment=this.db.query<Environment,[string]>('SELECT * FROM environments WHERE id=?').get(environment);
      if(existingEnvironment) {
        const job=this.job(environment);
        if(existingEnvironment.project!==project||job?.runtime!==runtime)
          throw new Error('Environment exists with another project or runtime');
        return {organization,project,environment,runtime,state:job.state,created};
      }
      if(this.db.query('SELECT 1 FROM provision_jobs WHERE runtime=?').get(runtime))throw new Error('Runtime belongs to another environment');
      if(this.db.query('SELECT 1 FROM environments WHERE project=? AND name=?').get(project,names.environment))
        throw new Error('Name already used');
      this.requireEnvironmentCapacity();
      this.db.query('INSERT INTO environments VALUES (?,?,?)').run(environment,project,names.environment);
      this.db.query('INSERT INTO provision_jobs(environment,runtime,actor,organization,state) VALUES (?,?,?,?,?)')
        .run(environment,runtime,actor,organization,'queued');
      this.record(actor,'environment.relinked',environment,{project});
      created.environment=true;
      return {organization,project,environment,runtime,state:'queued',created};
    }).immediate();
  }
  runtimeRouting(runtime:string):RuntimeRouting {
    const row=this.stRuntimeRouting.get(runtime);
    return this.routingOf(runtime,row?.revision??null,row?.maintenance??null,row?.placement??null);
  }
  /** Builds the routing object from the raw fields an admission row carries, validating
   * them exactly as runtimeRouting does (both steps throw on a malformed row). */
  runtimeRoutingFrom(runtime:string,revision:number|null,maintenance:number|null,placement:string|null):RuntimeRouting {
    return this.routingOf(runtime,revision,maintenance,placement);
  }
  private routingOf(runtime:string,revision:number|null,maintenance:number|null,placement:string|null):RuntimeRouting {
    if(revision===null)return {revision:0,maintenance:false,placement:null};
    const routing:RuntimeRouting={revision,maintenance:maintenance===1,
      placement:placement===null?null:validatePlacement(JSON.parse(placement))};
    resolveRuntimePlacement(runtime,routing);
    return routing;
  }
  /** Trusted operator only. No HTTP exposure; source fencing and drain are separate prerequisites. */
  changeRuntimeRouting(runtime:string,expectedRevision:number,action:'pause'|'stage'|'resume',placement?:RuntimePlacement):number {
    if(!Number.isSafeInteger(expectedRevision)||expectedRevision<0)throw new Error('Invalid routing revision');
    if(!['pause','stage','resume'].includes(action))throw new Error('Invalid routing action');
    const target=action==='stage'?validatePlacement(placement!):undefined;
    if(action!=='stage'&&placement!==undefined)throw new Error('Unexpected placement');
    return this.db.transaction(()=>{
      if(!this.runtimeReady(runtime))throw new Error('Runtime unavailable');
      const current=this.runtimeRouting(runtime);
      if(current.revision!==expectedRevision)throw new Error('Stale routing revision');
      if(action==='pause'&&current.maintenance||action!=='pause'&&!current.maintenance)throw new Error('Invalid routing transition');
      if(target)validatePlacementTransition(runtime,current.placement,target);
      if(action==='resume')placementServices(resolveRuntimePlacement(runtime,current));
      const revision=current.revision+1;
      if(!Number.isSafeInteger(revision))throw new Error('Routing revision exhausted');
      const next=target??current.placement;
      this.db.query(`INSERT INTO runtime_routing(runtime,revision,maintenance,placement) VALUES (?,?,?,?)
        ON CONFLICT(runtime) DO UPDATE SET revision=excluded.revision,maintenance=excluded.maintenance,placement=excluded.placement`)
        .run(runtime,revision,action==='resume'?0:1,next===null?null:JSON.stringify(next));
      this.record('system:placement','runtime.routing_'+action,runtime,{revision});
      if(action!=='stage') {
        const job=this.db.query<ProvisionJob,[string]>('SELECT * FROM provision_jobs WHERE runtime=?').get(runtime);
        if(job)
          this.notify(action==='pause'?'routing.paused':'routing.resumed',
            action==='pause'?'warning':'info','runtime.routing_'+action+'|'+runtime,
            this.notificationScope(job.environment,job.organization,job.runtime),'system:placement',
            action==='pause'?'routing_paused':'routing_resumed',{revision});
      }
      return revision;
    }).immediate();
  }
  /** One claimant, exactly once. Mirrors claimProvision: one immediate transaction, select
   * candidates, guard the update, return the claimed rows. Only the process holding the
   * installation worker lock calls this, so no lease stealing rule is needed. */
  claimNotifications(limit=20,leaseMs=NOTIFICATION_LEASE_MS):NotificationClaim[] {
    if(!Number.isInteger(limit)||limit<1||limit>200)throw new Error('Invalid notification limit');
    if(!Number.isInteger(leaseMs)||leaseMs<1000)throw new Error('Invalid notification lease');
    const now=Date.now();
    return this.db.transaction(()=>{
      const rows=this.db.query<NotificationDue,[number,number,number]>(`SELECT d.event event,d.channel channel,
        d.attempts attempts,o.kind kind,o.severity severity,o.organization organization,o.project project,
        o.environment environment,o.runtime runtime,o.actor actor,o.reason reason,o.detail detail,o.at at,
        o.last_at last_at,o.occurrences occurrences,o.window_until window_until
        FROM notification_delivery d JOIN notification_outbox o ON o.id=d.event
        WHERE (d.state='pending' AND d.next_attempt_at<=?) OR (d.state='claimed' AND d.claim_at<=?)
        ORDER BY o.at LIMIT ?`).all(now,now-leaseMs,limit);
      const claims:NotificationClaim[]=[];
      for(const row of rows) {
        const claim=randomUUID();
        const result=this.db.query(`UPDATE notification_delivery SET state='claimed',claim=?,claim_at=?,attempts=attempts+1
          WHERE event=? AND channel=? AND state IN ('pending','claimed')`).run(claim,now,row.event,row.channel);
        if(result.changes!==1)continue;
        let detail:NotificationDetail;
        try{detail=JSON.parse(row.detail);}catch{throw new Error('Invalid notification detail');}
        const subject:NotificationSubject={};
        if(row.organization)subject.organization=row.organization;
        if(row.project)subject.project=row.project;
        if(row.environment)subject.environment=row.environment;
        if(row.runtime)subject.runtime=row.runtime;
        claims.push({event:row.event,channel:row.channel,claim,attempts:row.attempts+1,kind:row.kind,
          severity:row.severity,subject,actor:row.actor,reason:row.reason,detail,at:row.at,last_at:row.last_at,
          occurrences:row.occurrences,window_until:row.window_until});
      }
      return claims;
    }).immediate();
  }
  /** Settlement mirrors the stale claim guard of finishProvision. Only the attempt holding
   * the current claim can move a row, so a replay of an older attempt is a stale claim and
   * is rejected. It never touches provision_jobs, audit_events or any operation state. */
  settleNotification(event:string,channel:NotificationChannel,claim:string,outcome:NotificationOutcome,error:string|null=null) {
    if(!['delivered','transient','failed'].includes(outcome))throw new Error('Invalid notification outcome');
    if(error!==null&&(typeof error!=='string'||error.length>60||!/^[a-z0-9_]+$/.test(error)))
      throw new Error('Invalid notification error token');
    const now=Date.now();
    this.db.transaction(()=>{
      if(outcome==='delivered') {
        const result=this.db.query(`UPDATE notification_delivery SET state='delivered',delivered_at=?,claim=NULL,
          last_error=NULL,next_attempt_at=? WHERE event=? AND channel=? AND claim=? AND state='claimed'`)
          .run(now,now,event,channel,claim);
        if(result.changes!==1)throw new Error('Stale notification claim');
        return;
      }
      const row=this.db.query<{attempts:number},[string,string]>(
        'SELECT attempts FROM notification_delivery WHERE event=? AND channel=?').get(event,channel);
      if(!row)throw new Error('Stale notification claim');
      // A permanent refusal, or an exhausted retry budget, settles failed and stays visible.
      const permanent=outcome==='failed'||row.attempts>=NOTIFICATION_MAX_ATTEMPTS;
      const next=permanent?now:now+this.notificationBackoffMs(row.attempts);
      const result=this.db.query(`UPDATE notification_delivery SET state=?,claim=NULL,last_error=?,next_attempt_at=?
        WHERE event=? AND channel=? AND claim=? AND state='claimed'`)
        .run(permanent?'failed':'pending',error,next,event,channel,claim);
      if(result.changes!==1)throw new Error('Stale notification claim');
    }).immediate();
  }
  private notificationBackoffMs(attempts:number):number {
    const index=Math.min(Math.max(attempts,1),NOTIFICATION_BACKOFF_SECONDS.length)-1;
    return (NOTIFICATION_BACKOFF_SECONDS[index]??NOTIFICATION_BACKOFF_SECONDS[0]!)*1000;
  }
  /** Retention, bounded per iteration. A row is pruned only when no delivery is pending or
   * claimed, so an undelivered event is never deleted: it ages visibly instead. */
  pruneNotifications(now=Date.now(),limit=500):number {
    if(!Number.isInteger(limit)||limit<1||limit>5000)throw new Error('Invalid notification limit');
    return this.db.transaction(()=>{
      const rows=this.db.query<{id:string},[number,number]>(`SELECT o.id FROM notification_outbox o
        WHERE o.expires_at < ? AND NOT EXISTS(SELECT 1 FROM notification_delivery d
          WHERE d.event=o.id AND d.state IN ('pending','claimed')) ORDER BY o.expires_at LIMIT ?`).all(now,limit);
      for(const row of rows) {
        this.db.query('DELETE FROM notification_delivery WHERE event=?').run(row.id);
        this.db.query('DELETE FROM notification_outbox WHERE id=?').run(row.id);
      }
      return rows.length;
    }).immediate();
  }
  /** Read-only delivery state. Already safe fields only: no recipient, no rendered body.
   * With an actor, only the events that actor may see: an event belongs to its organization,
   * or, when a producer recorded only a runtime or an environment, to the organization that
   * owns it now. Owners and admins of that organization see it. An event that belongs to no
   * organization (installation start, worker restarts) is shown to owners and admins of the
   * organization created at installation bootstrap, or of any organization while no
   * bootstrap is recorded (a lab catalog). Without an actor: every event, for trusted callers. */
  listNotifications(limit=50,actor?:string) {
    if(!Number.isInteger(limit)||limit<1||limit>500)throw new Error('Invalid notification limit');
    const columns=`o.id id,o.kind kind,o.severity severity,o.at at,
      o.last_at last_at,o.occurrences occurrences,o.reason reason,o.window_until window_until,
      o.organization organization,o.project project,o.environment environment,o.runtime runtime,
      d.channel channel,d.state state,d.attempts attempts,d.last_error last_error
      FROM notification_outbox o JOIN notification_delivery d ON d.event=o.id`;
    if(actor===undefined)
      return this.db.query<NotificationSummary,[number]>(`SELECT ${columns}
        ORDER BY o.at DESC,d.channel LIMIT ?`).all(limit);
    this.actor(actor);
    return this.db.query<NotificationSummary,[string,string,number]>(`WITH scoped AS (SELECT ${columns.replace(
      'FROM notification_outbox',`,COALESCE(o.organization,
        (SELECT p.organization FROM provision_jobs j JOIN environments e ON e.id=j.environment
          JOIN projects p ON p.id=e.project WHERE j.runtime=o.runtime),
        (SELECT p.organization FROM environments e JOIN projects p ON p.id=e.project WHERE e.id=o.environment),
        (SELECT p.organization FROM projects p WHERE p.id=o.project)) scope
      FROM notification_outbox`)}),
      mine AS (SELECT organization FROM memberships WHERE actor=? AND role IN ('owner','admin'))
      SELECT id,kind,severity,at,last_at,occurrences,reason,window_until,organization,project,environment,runtime,
        channel,state,attempts,last_error FROM scoped
      WHERE scope IN (SELECT organization FROM mine)
        OR (scope IS NULL AND (
          (SELECT organization FROM installation_bootstrap WHERE singleton=1) IN (SELECT organization FROM mine)
          OR (NOT EXISTS (SELECT 1 FROM installation_bootstrap) AND EXISTS (SELECT 1 FROM memberships WHERE actor=? AND role IN ('owner','admin')))))
      ORDER BY at DESC,channel LIMIT ?`).all(actor,actor,limit);
  }
  close(){this.storeClosed=true;this.db.close();}
}
