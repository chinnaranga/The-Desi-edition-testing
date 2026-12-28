export function databaseAdapter(db) {
return {
  prepare(query) {
    const stmt=db.prepare(query);
    return {bind(...args) {return {
      first(key){const row=stmt.get(...args);return key?row?.[key]:row},
      run(){return {meta:stmt.run(...args)}},
      all(){return {results:stmt.all(...args)}},
    }}};
  },
  batch(statements){
    db.exec('BEGIN');
    try {
      const result=statements.map(s=>s.all());
      db.exec('COMMIT');
      return result;
    } catch(error) {db.exec('ROLLBACK');throw error}
  },
};
}
