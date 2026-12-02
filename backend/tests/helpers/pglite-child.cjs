// Test yardımcısı: PGlite'ı Jest VM'i dışında, ayrı bir Node sürecinde çalıştırır (PGlite dinamik
// import kullandığından Jest içinde doğrudan yüklenemiyor). Sorgular IPC ile gelir.
const { PGlite } = require('@electric-sql/pglite');
const { vector } = require('@electric-sql/pglite/vector');

const db = process.argv.includes('--vector') ? new PGlite({ extensions: { vector } }) : new PGlite();
process.on('message', async ({ id, sql }) => {
  try {
    const res = await db.query(sql);
    process.send({ id, rows: res.rows });
  } catch (e) {
    process.send({ id, error: e && e.message ? e.message : String(e) });
  }
});
process.send({ ready: true });
