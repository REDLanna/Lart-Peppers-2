'use strict';
const path = require('node:path');
const DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'database', 'store.db');

let _db = null;

function getDb() {
  if (_db) return _db;
  try {
    const { DatabaseSync } = require('node:sqlite');
    _db = new DatabaseSync(DB_PATH);
    _db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');
    return _db;
  } catch (e) {
    try {
      const Database = require('better-sqlite3');
      _db = new Database(DB_PATH);
      _db.pragma('foreign_keys = ON');
      _db.pragma('journal_mode = WAL');
      return _db;
    } catch (e2) {
      throw new Error(
        'SQLite indisponível. Use Node.js >= 22 (sqlite nativo) ou rode: npm install better-sqlite3'
      );
    }
  }
}

function run(sql, params = []) {
  return getDb().prepare(sql).run(...params);
}
function all(sql, params = []) {
  return getDb().prepare(sql).all(...params);
}
function get(sql, params = []) {
  return getDb().prepare(sql).get(...params);
}
function exec(sql) {
  return getDb().exec(sql);
}
function transaction(fn) {
  const db = getDb();
  if (typeof db.transaction === 'function') {
    return db.transaction(fn)();
  }
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch {}
    throw e;
  }
}

module.exports = { getDb, run, all, get, exec, transaction, DB_PATH };
