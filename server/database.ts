import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

export function openDatabase(filename:string):DatabaseSync {
  if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true });
  const db = new DatabaseSync(filename);
  db.function('new_id', () => randomUUID());
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE COLLATE NOCASE,
      passwordHash TEXT, demo INTEGER NOT NULL DEFAULT 0,
      accent TEXT NOT NULL DEFAULT 'green', mode TEXT NOT NULL DEFAULT 'system'
    );
    CREATE TABLE IF NOT EXISTS sessions (
      digest TEXT PRIMARY KEY, userId TEXT NOT NULL REFERENCES users(id), expiresAt INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS workspaces (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS members (
      workspaceId TEXT NOT NULL REFERENCES workspaces(id), userId TEXT NOT NULL REFERENCES users(id),
      role TEXT NOT NULL, PRIMARY KEY (workspaceId,userId)
    );
    CREATE INDEX IF NOT EXISTS member_user ON members(userId);
    CREATE TABLE IF NOT EXISTS invitations (
      digest TEXT PRIMARY KEY, workspaceId TEXT NOT NULL REFERENCES workspaces(id),
      createdBy TEXT NOT NULL REFERENCES users(id), expiresAt INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY, workspaceId TEXT NOT NULL REFERENCES workspaces(id),
      name TEXT NOT NULL, color TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY, workspaceId TEXT NOT NULL REFERENCES workspaces(id), projectId TEXT REFERENCES projects(id),
      parentId TEXT REFERENCES tasks(id), creatorId TEXT NOT NULL REFERENCES users(id),
      title TEXT NOT NULL, description TEXT NOT NULL, status TEXT NOT NULL, manualStatus TEXT NOT NULL,
      blocked INTEGER NOT NULL, priority TEXT NOT NULL, startDate TEXT NOT NULL, dueDate TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1, deletedBatch TEXT, deletedRoot TEXT, expiresAt TEXT, deletedAt TEXT
    );
    CREATE INDEX IF NOT EXISTS task_parent ON tasks(parentId);
    CREATE INDEX IF NOT EXISTS task_active_children ON tasks(parentId,status) WHERE deletedBatch IS NULL;
    CREATE INDEX IF NOT EXISTS task_workspace ON tasks(workspaceId);
    CREATE INDEX IF NOT EXISTS task_batch ON tasks(deletedBatch);
    CREATE TABLE IF NOT EXISTS assignments (
      taskId TEXT NOT NULL REFERENCES tasks(id), userId TEXT NOT NULL REFERENCES users(id),
      PRIMARY KEY (taskId,userId)
    );
    CREATE TABLE IF NOT EXISTS comments (
      id TEXT PRIMARY KEY, taskId TEXT NOT NULL REFERENCES tasks(id), authorId TEXT NOT NULL REFERENCES users(id),
      body TEXT NOT NULL, parentId TEXT REFERENCES comments(id), createdAt TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS history (
      id TEXT PRIMARY KEY, taskId TEXT NOT NULL REFERENCES tasks(id), authorId TEXT REFERENCES users(id),
      body TEXT NOT NULL, createdAt TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS comment_task ON comments(taskId);
    CREATE INDEX IF NOT EXISTS history_task ON history(taskId);
    CREATE TABLE IF NOT EXISTS history_changes (
      eventId TEXT NOT NULL REFERENCES history(id), field TEXT NOT NULL,
      beforeValue TEXT NOT NULL, afterValue TEXT NOT NULL, undoOf TEXT REFERENCES history(id),
      PRIMARY KEY (eventId,field)
    );
    CREATE TABLE IF NOT EXISTS task_transitions (
      eventId TEXT PRIMARY KEY REFERENCES history(id),
      fromStatus TEXT NOT NULL, toStatus TEXT NOT NULL,
      reviewPart TEXT, reviewNote TEXT
    );
  `);
  transaction(db, () => {
    const commentColumns = db.prepare('PRAGMA table_info(comments)').all();
    if (!commentColumns.some(column => column.name === 'imageName')) {
      db.exec('ALTER TABLE comments ADD COLUMN imageName TEXT');
    }
    for (const table of ['projects','tasks']) {
      const columns = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(row => row.name));
      if (!columns.has('workflow')) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN workflow TEXT NOT NULL DEFAULT 'normal'
          CHECK (workflow IN ('easy','normal','hard'))`);
      }
      if (!columns.has('requiresTest')) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN requiresTest INTEGER NOT NULL DEFAULT 0 CHECK (requiresTest IN (0,1))`);
      }
    }
  });
  return db;
}

// All hierarchy changes and their history entries commit in the same transaction.
export function transaction<T>(db:DatabaseSync, fn:() => T):T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
