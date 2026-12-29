import {Database,type SQLQueryBindings,type Statement} from 'bun:sqlite';
import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {chmodSync} from 'node:fs';
import {hasSchema,migrateStore,refuseNewer} from './store-version';

export type KeyKind = 'publishable' | 'secret';
/** `environment` holds the opaque runtime id (`e_<24 hex>`), not the catalog's environment
 * UUID: the gateway resolves keys by runtime, and a project move keeps it. */
export type KeyRecord = {id:string;environment:string;kind:KeyKind;name:string;created_at:number;revoked_at:number|null;
  /** The publishable key itself, for one issued since 0.5.0; never for a secret key. */
  token?:string|null};
/** Bumped with each step of the key store ladder; lab/upgrade.py reads it to guard a rollback. */
export const KEY_STORE_SCHEMA_VERSION=0;
/** A key's name, as on Supabase: 4 to 64 characters, lowercase letters, digits and underscores. */
export const KEY_NAME=/^[a-z_][a-z0-9_]{3,63}$/;
const digest=(token:string)=>createHash('sha256').update(token).digest('hex');

/** Local key metadata and never a signing secret. A secret key is kept only as its SHA-256 digest
 * and shown once, when issued. A publishable key is public by design (it ships in web pages and
 * apps), so, as on Supabase, it is kept as well and can be shown again; its digest still decides
 * every lookup. Parent must be private.
 * The management key handler enforces scope; direct callers must authorize first.
 */
export class KeyStore {
  private db:Database;
  private storeClosed=false;
  /** The key lookup compiled once here instead of through db.query()'s statement cache.
   * Stateless: environment, digest and epoch all arrive as bound parameters. */
  private stResolve:Statement<{kind:KeyKind},[string,string,number]>;
  private epoch:(runtime:string)=>number=()=>0;
  useRuntimeEpoch(provider:(runtime:string)=>number){this.epoch=provider;}
  /** While an upgrade waits for its health checks, the supervisor's probe presents a per-start
   * token as its key (src/gateway/hold-bypass.ts). Asked only when no stored key matched, so the
   * store is read on every probe exactly as for an application. */
  confirmationProbe?:(environment:string,token:string)=>boolean;
  constructor(path:string) {
    // Same raise as Catalog's (see there): bun:sqlite's default 20 slot db.query() cache
    // stops serving hits once a store has run more distinct statements than it holds.
    Database.MAX_QUERY_CACHE_SIZE=Math.max(Database.MAX_QUERY_CACHE_SIZE,1024);
    this.db=new Database(path,{create:true,strict:true});
    try {
      this.db.exec('PRAGMA busy_timeout=5000;');
      refuseNewer(this.db,'Key store',KEY_STORE_SCHEMA_VERSION);
      if(path!==':memory:') chmodSync(path,0o600);
      this.db.exec('PRAGMA journal_mode=DELETE;');
      this.migrate();
      this.stResolve=this.guarded(this.db.prepare<{kind:KeyKind},[string,string,number]>('SELECT kind FROM api_keys WHERE environment=? AND digest=? AND revoked_at IS NULL AND runtime_epoch=?'));
    } catch(error) {this.db.close();throw error;}
  }
  /** Statement.get on a finalized statement returns the row it last read instead of failing
   * (measured on Bun 1.3.14; isFinalized stays false after Database.close() there too), so a
   * closed store would answer from memory. Same guard as the catalog's: a closed store must
   * throw like a fresh db.query() does. */
  private guarded<Row,Params extends SQLQueryBindings[]>(statement:Statement<Row,Params>):Statement<Row,Params> {
    const get=statement.get.bind(statement) as (...params:Params)=>Row|undefined;
    const isClosed=()=>this.storeClosed||statement.isFinalized;
    (statement as {get:(...params:Params)=>Row|undefined}).get=(...params:Params)=>{
      if(isClosed())throw new RangeError('Cannot use a closed database');
      return get(...params);
    };
    return statement;
  }
  private migrate() {
    const ready=()=>hasSchema(this.db,{api_keys:['runtime_epoch','name','token']},['api_keys_environment']);
    migrateStore(this.db,'Key store',KEY_STORE_SCHEMA_VERSION,ready,version=>{
      this.db.exec(`CREATE TABLE IF NOT EXISTS api_keys(
        id TEXT PRIMARY KEY, environment TEXT NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ('publishable','secret')),
        digest TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, revoked_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS api_keys_environment ON api_keys(environment);`);
      if(version<1) {
        // Columns added before the ladder: version 0 is the shape with all three, and a store of an
        // earlier release may lack some of them.
        const columns=this.db.query<{name:string},[]>('PRAGMA table_info(api_keys)').all().map(column=>column.name);
        if(!columns.includes('runtime_epoch'))this.db.exec('ALTER TABLE api_keys ADD COLUMN runtime_epoch INTEGER NOT NULL DEFAULT 0');
        if(!columns.includes('name'))this.db.exec("ALTER TABLE api_keys ADD COLUMN name TEXT NOT NULL DEFAULT 'default'");
        if(!columns.includes('token'))this.db.exec("ALTER TABLE api_keys ADD COLUMN token TEXT CHECK(token IS NULL OR kind='publishable')");
      }
    });
  }
  issue(environment:string,kind:KeyKind='publishable',name='default') {
    if(!/^[a-z][a-z0-9_]{1,30}$/.test(environment)) throw new Error('Invalid environment');
    if(kind!=='publishable' && kind!=='secret') throw new Error('Invalid key kind');
    if(!KEY_NAME.test(name)) throw new Error('Invalid key name');
    const token=`sb_${kind}_${randomBytes(32).toString('base64url')}`;
    const id=randomUUID();
    const epoch=this.epoch(environment);
    if(!Number.isSafeInteger(epoch)||epoch<0)throw new Error('Invalid runtime epoch');
    this.db.query('INSERT INTO api_keys(id,environment,kind,digest,created_at,revoked_at,runtime_epoch,name,token) VALUES (?,?,?,?,?,NULL,?,?,?)').run(id,environment,kind,digest(token),Date.now(),epoch,name,kind==='publishable'?token:null);
    return {id,token};
  }
  resolve(environment:string,token:string):KeyKind|null {
    if(token.length>8192) return null;
    const row=this.stResolve.get(environment,digest(token),this.epoch(environment));
    if(row)return row.kind;
    return this.confirmationProbe?.(environment,token)?'publishable':null;
  }
  /** resolve() against an epoch the caller already read (the gateway's combined admission
   * row), so verifying a key costs one read instead of two. The epoch is still a bound
   * parameter and the store is still read fresh on every call. */
  resolveAt(environment:string,token:string,epoch:number):KeyKind|null {
    if(token.length>8192) return null;
    const row=this.stResolve.get(environment,digest(token),epoch);
    if(row)return row.kind;
    return this.confirmationProbe?.(environment,token)?'publishable':null;
  }
  /** Reads the store; throws when it cannot. For `GET /health`, which confirms an upgrade. */
  check() {
    this.db.query('SELECT count(*) AS n FROM api_keys').get();
  }
  revoke(environment:string,id:string):boolean {
    return this.db.query('UPDATE api_keys SET revoked_at=?,token=NULL WHERE id=? AND environment=? AND revoked_at IS NULL')
      .run(Date.now(),id,environment).changes===1;
  }
  /** Every active key of one runtime, for a deleted or moved environment. Returns how many. */
  revokeAll(environment:string):number {
    return this.db.query('UPDATE api_keys SET revoked_at=?,token=NULL WHERE environment=? AND revoked_at IS NULL')
      .run(Date.now(),environment).changes;
  }
  /** Clean up only keys invalidated by an earlier runtime generation. */
  revokeBeforeEpoch(environment:string,epoch:number):number {
    if(!Number.isSafeInteger(epoch)||epoch<0)throw new Error('Invalid runtime epoch');
    return this.db.query('UPDATE api_keys SET revoked_at=?,token=NULL WHERE environment=? AND runtime_epoch<? AND revoked_at IS NULL')
      .run(Date.now(),environment,epoch).changes;
  }
  list(environment:string):KeyRecord[] {
    return this.db.query<KeyRecord,[string]>("SELECT id,environment,kind,name,created_at,revoked_at,CASE WHEN kind='publishable' AND revoked_at IS NULL THEN token END AS token FROM api_keys WHERE environment=? ORDER BY created_at,id").all(environment);
  }
  close(){this.storeClosed=true;this.db.close();}
}
