export function saveSoldUrl(db, { url, userId, service, plan, price }) {
  return db
    .prepare('INSERT INTO sold_urls (url, user_id, service, plan, price) VALUES (?, ?, ?, ?, ?) RETURNING *')
    .get(url, userId, service, plan, price);
}

export function findSoldUrl(db, url) {
  return db.prepare('SELECT * FROM sold_urls WHERE url = ?').get(url);
}
