/** SQLite project repository. Revisions cover the entire production, including nested references. */
import { z } from 'zod'
import { formats, aspects, frames, moves, stages, routes } from './model.mjs'

const id = z.uuid()
const title = z.string().trim().min(1).max(100)
const text = z.string().max(8000)
const number = (max) => z.int().min(1).max(max)
const asset = z.strictObject({ id, name: title, notes: text, visual: text })
const shot = z
  .strictObject({
    id,
    description: text,
    dialogue: text,
    prompt: text,
    frame: z.enum(frames),
    move: z.enum(moves),
    seconds: number(600),
    scene: z.union([id, z.literal('')]),
    cast: z.array(id).max(300),
  })
  .refine((item) => Boolean(item.description.trim() || item.dialogue.trim()))
const episode = z.strictObject({
  id,
  title,
  stage: z.enum(stages),
  summary: text,
  script: z.string().max(100000),
  shots: z.array(shot).max(500),
})
const unique = (values) => new Set(values).size === values.length
const distinct = (items) => unique(items.map((x) => x.id))
const library = z
  .array(asset)
  .max(300)
  .refine(distinct)
  .refine((items) => unique(items.map((x) => x.name)))

const production = z
  .strictObject({
    title,
    format: z.enum(formats),
    aspect: z.enum(aspects),
    count: number(999),
    duration: number(7200),
    genre: text,
    style: text,
    outline: z.string().max(50000),
    route: z.enum(routes),
    characters: library,
    scenes: library,
    episodes: z.array(episode).max(999).refine(distinct),
  })
  .refine((p) => {
    const locations = new Set(['', ...p.scenes.map((x) => x.id)])
    const people = new Set(p.characters.map((x) => x.id))
    return p.episodes.every(
      (e) =>
        distinct(e.shots) &&
        e.shots.every((s) => locations.has(s.scene) && unique(s.cast) && s.cast.every((key) => people.has(key))),
    )
  })

const command = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('list') }),
  z.strictObject({ op: z.literal('read'), id }),
  z.strictObject({ op: z.literal('create'), data: production }),
  z.strictObject({ op: z.literal('save'), data: production, id, version: number(Number.MAX_SAFE_INTEGER) }),
  z.strictObject({ op: z.literal('delete'), id, version: number(Number.MAX_SAFE_INTEGER) }),
])
const SCHEMA_VERSION = 4

/** @param {import('node:sqlite').DatabaseSync} db Dedicated connection.
 * @param {string} owner Host-selected namespace, never taken from the request.
 * @returns Repository bound to that owner.
 */
export function repository(db, owner) {
  const version = db.prepare('PRAGMA user_version').get().user_version
  if (version > SCHEMA_VERSION) throw new Error('Unsupported studio database version')
  if (!version)
    db.exec(`BEGIN IMMEDIATE;
    CREATE TABLE projects(owner TEXT, id TEXT, version INTEGER, updated INTEGER, data TEXT, PRIMARY KEY(owner,id));
    CREATE TABLE events(owner TEXT, project TEXT, request TEXT, kind TEXT, at INTEGER, body TEXT,
      PRIMARY KEY(owner,project,request,kind));
    CREATE TRIGGER cleanup AFTER DELETE ON projects BEGIN
      DELETE FROM events WHERE owner=OLD.owner AND project=OLD.id;
    END;
    PRAGMA user_version=1; COMMIT;`)
  if (version < 2)
    db.exec(`BEGIN IMMEDIATE;
    CREATE TABLE pictures(
      owner TEXT NOT NULL, project TEXT NOT NULL, uid TEXT PRIMARY KEY, target TEXT NOT NULL,
      created INTEGER NOT NULL, provider TEXT NOT NULL, prompt TEXT NOT NULL, refs TEXT NOT NULL,
      state TEXT NOT NULL, error TEXT, remote TEXT, pinned INTEGER NOT NULL DEFAULT 0,
      width INTEGER, height INTEGER, data BLOB, thumb BLOB);
    CREATE INDEX album ON pictures(owner,project,target);
    CREATE UNIQUE INDEX selection ON pictures(owner,project,target) WHERE pinned=1;
    CREATE UNIQUE INDEX rendering ON pictures(owner,project,target) WHERE state IN ('queued','running');
    CREATE TRIGGER drop_pictures AFTER DELETE ON projects BEGIN
      DELETE FROM pictures WHERE owner=OLD.owner AND project=OLD.id;
    END;
    PRAGMA user_version=2; COMMIT;`)
  if (version < 3)
    db.exec(`BEGIN IMMEDIATE;
    CREATE TABLE clips(
      owner TEXT NOT NULL,project TEXT NOT NULL,uid TEXT PRIMARY KEY,target TEXT NOT NULL,
      created INTEGER NOT NULL,provider TEXT NOT NULL,kind TEXT NOT NULL,base TEXT,output TEXT,
      source TEXT,prompt TEXT NOT NULL,seconds INTEGER,resolution TEXT,aspect TEXT,remote TEXT,
      state TEXT NOT NULL,error TEXT,pinned INTEGER NOT NULL DEFAULT 0,mime TEXT,bytes INTEGER);
    CREATE INDEX clip_album ON clips(owner,project,target);
    CREATE UNIQUE INDEX clip_pick ON clips(owner,project,target) WHERE pinned=1;
    CREATE UNIQUE INDEX clip_active ON clips(owner,project,target) WHERE state IN ('queued','running');
    CREATE TABLE clip_parts(uid TEXT,n INTEGER,data BLOB NOT NULL,PRIMARY KEY(uid,n)) WITHOUT ROWID;
    CREATE TRIGGER drop_parts AFTER DELETE ON clips BEGIN
      DELETE FROM clip_parts WHERE uid=OLD.uid;
    END;
    CREATE TRIGGER drop_clips AFTER DELETE ON projects BEGIN
      DELETE FROM clips WHERE owner=OLD.owner AND project=OLD.id;
    END;
    PRAGMA user_version=3; COMMIT;`)
  if (version < 4)
    db.exec(`BEGIN IMMEDIATE;
    CREATE TABLE mixes(owner TEXT,project TEXT,revision INTEGER NOT NULL,data TEXT NOT NULL,PRIMARY KEY(owner,project));
    CREATE TABLE sounds(owner TEXT,project TEXT,uid TEXT PRIMARY KEY,name TEXT NOT NULL,kind TEXT NOT NULL,bytes INTEGER,data BLOB NOT NULL);
    CREATE INDEX sound_library ON sounds(owner,project);
    CREATE TABLE speeches(owner TEXT,project TEXT,hash TEXT,data BLOB NOT NULL,PRIMARY KEY(owner,project,hash));
    CREATE TABLE masters(owner TEXT,project TEXT,uid TEXT PRIMARY KEY,title TEXT,created INTEGER,stage TEXT,state TEXT,done INTEGER,total INTEGER,error TEXT,seconds INTEGER,mime TEXT,bytes INTEGER,srt TEXT,version INTEGER,revision INTEGER);
    CREATE INDEX master_list ON masters(owner,project);
    CREATE TABLE master_parts(uid TEXT,n INTEGER,data BLOB NOT NULL,PRIMARY KEY(uid,n)) WITHOUT ROWID;
    CREATE TRIGGER drop_master_parts AFTER DELETE ON masters BEGIN
      DELETE FROM master_parts WHERE uid=OLD.uid;
    END;
    CREATE TRIGGER drop_mix AFTER DELETE ON projects BEGIN
      DELETE FROM mixes WHERE owner=OLD.owner AND project=OLD.id;
      DELETE FROM sounds WHERE owner=OLD.owner AND project=OLD.id;
      DELETE FROM speeches WHERE owner=OLD.owner AND project=OLD.id;
      DELETE FROM masters WHERE owner=OLD.owner AND project=OLD.id;
    END;
    PRAGMA user_version=${SCHEMA_VERSION}; COMMIT;`)
  const conflict = { error: 'conflict' }
  return {
    event(project, request, kind, body) {
      return (
        db
          .prepare('INSERT INTO events SELECT owner,id,?,?,?,? FROM projects WHERE owner=? AND id=?')
          .run(request, kind, Date.now(), JSON.stringify(body), owner, project).changes === 1
      )
    },
    execute(input) {
      const parsed = command.safeParse(input)
      if (!parsed.success) return { error: 'invalid' }
      const c = parsed.data
      const args = [owner, c.id]
      switch (c.op) {
        case 'list':
          return {
            projects: db
              .prepare(
                `SELECT id,version,updated,json_extract(data,'$.title') AS title,
            json_extract(data,'$.format') AS format,json_array_length(data,'$.episodes') AS episodes,
              (SELECT count(*) FROM pictures WHERE owner=p.owner AND project=p.id AND state='ready') AS images,
              (SELECT count(*) FROM clips WHERE owner=p.owner AND project=p.id AND state='ready') AS videos,
              (SELECT count(*) FROM masters WHERE owner=p.owner AND project=p.id AND state='ready') AS exports
            FROM projects AS p WHERE owner=? ORDER BY updated DESC,p.rowid DESC`,
              )
              .all(owner),
          }
        case 'read': {
          const row = db.prepare('SELECT * FROM projects WHERE owner=? AND id=?').get(...args)
          if (!row) return conflict
          return { id: row.id, version: row.version, data: production.parse(JSON.parse(row.data)) }
        }
        case 'create': {
          const key = crypto.randomUUID()
          db.prepare('INSERT INTO projects VALUES(?,?,1,?,?)').run(owner, key, Date.now(), JSON.stringify(c.data))
          return { id: key, version: 1, data: c.data }
        }
        case 'save':
          return db
            .prepare('UPDATE projects SET version=version+1,updated=?,data=? WHERE owner=? AND id=? AND version=?')
            .run(Date.now(), JSON.stringify(c.data), ...args, c.version).changes
            ? { id: c.id, version: c.version + 1, data: c.data }
            : conflict
        case 'delete':
          return db.prepare('DELETE FROM projects WHERE owner=? AND id=? AND version=?').run(...args, c.version)
            .changes
            ? { deleted: true }
            : conflict
      }
    },
  }
}
