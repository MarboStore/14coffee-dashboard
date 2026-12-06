"use strict";

/* Read only the Office Open XML parts that provide the accounting register. */
async function readWorkbook(buffer) {
  const zip = openWorkbookZip(buffer);
  const workbookPath = "xl/workbook.xml";
  const workbook = await zip.xml(workbookPath);
  const relations = await zip.xml("xl/_rels/workbook.xml.rels");
  const sheet = elements(workbook, "sheet").find(item => item.getAttribute("name") === "ทะเบียนรับจ่าย");
  if (!sheet) throw new Error("ไม่พบชีตทะเบียนรับจ่ายในไฟล์บัญชี");
  const relationId = sheet.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id");
  const sheetTarget = elements(relations, "Relationship").find(item => item.getAttribute("Id") === relationId)?.getAttribute("Target");
  if (!sheetTarget) throw new Error("ไฟล์บัญชีไม่มีตำแหน่งชีตทะเบียนรับจ่าย");
  const sheetPath = officePath(workbookPath, sheetTarget);
  const paths = [zip.xml(sheetPath), zip.xml("xl/sharedStrings.xml", true)];
  const sidecar = sheetPath.replace(/([^/]+)$/, "_rels/$1.rels");
  paths.push(zip.xml(sidecar, true));
  const [register, strings, sheetRelations] = await Promise.all(paths);
  const shared = elements(strings, "si").map(officeText);
  const relationLinks = new Map(elements(sheetRelations, "Relationship").map(item => [item.getAttribute("Id"), item.getAttribute("Target")]));
  const cellLinks = new Map(elements(register, "hyperlink").map(item => [item.getAttribute("ref"),
    relationLinks.get(item.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id"))]));
  const date1904 = ["1","true"].includes(elements(workbook, "workbookPr")[0]?.getAttribute("date1904"));
  const table = new Map();
  for (const item of elements(register, "row")) {
    const cells = new Map();
    for (const cell of elements(item, "c")) {
      const ref = cell.getAttribute("r");
      const col = ref?.match(/^[A-Z]+/)?.[0];
      if (!col || cell.getAttribute("t") === "e") continue;
      const raw = elements(cell, "v")[0]?.textContent ?? "";
      const type = cell.getAttribute("t");
      let value = raw;
      if (type === "s") value = shared[Number(raw)] ?? "";
      if (type === "inlineStr") value = officeText(cell);
      if (col === "Q") {
        const formula = elements(cell, "f")[0]?.textContent ?? "";
        const formulaLink = formula.match(/(?:^|\b)HYPERLINK\("([^"]+)"/i)?.[1];
        value = [value, cellLinks.get(ref), formulaLink].filter(Boolean).join("\n");
      }
      cells.set(col, String(value).trim());
    }
    table.set(Number(item.getAttribute("r")), cells);
  }
  const headers = table.get(6);
  if (!headers || headers.get("B") !== "รหัสรายการ" || headers.get("K") !== "ยอดเงิน (บาท)") {
    throw new Error("หัวตารางไม่ตรงกับทะเบียนบัญชี 14 Coffee");
  }
  const rows = [];
  for (const [number, cells] of table) {
    if (number < 7) continue;
    const [id,date,type,category,description,channel,amount,status,reference,evidence] = ["B","C","F","G","H","J","K","O","P","Q"]
      .map(key => cells.get(key) ?? "");
    if (![id,date,type,description,amount].some(Boolean)) continue;
    rows.push({
      id, date: accountingDate(date, date1904), type, category, description, channel,
      amount: amount && Number.isFinite(Number(amount.replaceAll(",", ""))) ? Math.round(Number(amount.replaceAll(",", "")) * 100) : null,
      status, reference, evidence: evidenceLinks(evidence)
    });
  }
  return validateRows(rows);
}

const kinds = new Map([["ยอดขาย","income"],["รับอื่น","income"],["คืนเงินลูกค้า","expense"],
  ["จ่ายดำเนินงาน","expense"],["จ่ายอื่น","expense"],["โอนภายใน","transfer"]]);

function validateRows(rows) {
  const counts = new Map();
  for (const row of rows) {
    const id = row.id.toUpperCase();
    if (id && row.status !== "ยกเลิก") counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return rows.map(row => {
    const kind = kinds.get(row.type);
    const duplicate = counts.get(row.id.toUpperCase()) > 1;
    const valid = Boolean(row.id && row.date && kind && Number.isSafeInteger(row.amount) && row.amount >= 0);
    const counted = valid && !duplicate && row.status === "ยืนยันแล้ว" && kind !== "transfer";
    let label = row.status || "รอตรวจสอบ";
    if (row.status !== "ยกเลิก") {
      if (duplicate) label = "รหัสซ้ำ";
      else if (!valid) label = "ข้อมูลไม่ครบ";
      else if (kind === "transfer" && row.status === "ยืนยันแล้ว") label = "โอนภายใน";
    }
    return {...row, kind, counted, label};
  });
}

function accountingDate(value, date1904) {
  if (/^\d+(?:\.\d+)?$/.test(value)) {
    const serial = Math.floor(Number(value));
    if (serial < 1 || serial > 150000) return "";
    const origin = date1904 ? Date.UTC(1904,0,1) : Date.UTC(1899,11,serial >= 60 ? 30 : 31);
    return new Date(origin + serial * 86400000).toISOString().slice(0,10);
  }
  const iso = value.match(/^(\d{4})-(\d{2})-(\d{2})(?:T|$)/);
  const thai = value.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2}|\d{4})$/);
  if (!iso && !thai) return "";
  let [year, month, day] = iso ? iso.slice(1).map(Number) : thai.slice(1).map(Number).reverse();
  if (year < 100) year += 2500;
  if (year >= 2400) year -= 543;
  const date = new Date(Date.UTC(year, month-1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month-1 && date.getUTCDate() === day
    ? date.toISOString().slice(0,10) : "";
}

function evidenceLinks(text) {
  const links = new Set();
  for (const address of text.match(/https:\/\/[^\s|,;<>"]+/g) ?? []) {
    try {
      const url = new URL(address);
      if (url.protocol === "https:" && !url.username && !url.password && ["drive.google.com","docs.google.com"].includes(url.hostname)) {
        const id = url.pathname.match(/\/d\/([\w-]+)/)?.[1] ?? url.searchParams.get("id") ?? url.href;
        if (![...links].some(item => item.id === id)) links.add({id, href:url.href});
      }
    } catch { /* Ignore malformed links from pasted cells. */ }
  }
  return [...links].map(item => item.href);
}

function elements(node, localName) {
  return node ? Array.from(node.getElementsByTagNameNS("*",localName)) : [];
}
function officeText(node) {
  return elements(node,"t").filter(item => item.parentElement?.localName !== "rPh").map(item => item.textContent).join("");
}
function officePath(base, target) {
  return new URL(target, "https://workbook.invalid/" + base).pathname.slice(1);
}

function openWorkbookZip(buffer) {
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  const decoder = new TextDecoder();
  const files = new Map();
  const fail = () => new Error("อ่านไฟล์ Excel ไม่ได้ โปรดเลือกไฟล์ .xlsm หรือ .xlsx ที่เปิดได้");
  if (bytes.length > 30 * 1024 * 1024) throw new Error("ไฟล์บัญชีมีขนาดเกิน 30 MB");
  let end = bytes.length - 22;
  const min = Math.max(0, end - 65535);
  while (end >= min && !(view.getUint32(end,true) === 0x06054b50 && end + 22 + view.getUint16(end+20,true) === bytes.length)) end--;
  if (end < min) throw fail();
  let offset = view.getUint32(end+16,true);
  const entries = view.getUint16(end+10,true);
  for (let index=0; index<entries; index++) {
    if (offset + 46 > end || view.getUint32(offset,true) !== 0x02014b50) throw fail();
    const nameLength = view.getUint16(offset+28,true);
    const name = decoder.decode(bytes.subarray(offset+46,offset+46+nameLength));
    files.set(name,{method:view.getUint16(offset+10,true),size:view.getUint32(offset+20,true),
      expanded:view.getUint32(offset+24,true),start:view.getUint32(offset+42,true)});
    offset += 46 + nameLength + view.getUint16(offset+30,true) + view.getUint16(offset+32,true);
  }
  return {async xml(name,optional=false) {
    const file = files.get(name);
    if (!file && optional) return null;
    if (!file || file.expanded > 24 * 1024 * 1024 || file.start + 30 > end ||
        view.getUint32(file.start,true) !== 0x04034b50) throw fail();
    const begin = file.start + 30 + view.getUint16(file.start+26,true) + view.getUint16(file.start+28,true);
    if (begin+file.size > end) throw fail();
    const data = bytes.subarray(begin,begin+file.size);
    let xml;
    if (file.method === 0) xml = decoder.decode(data);
    else if (file.method === 8) {
      if (!globalThis.DecompressionStream) throw new Error("เบราว์เซอร์นี้อ่าน Excel ไม่ได้ โปรดใช้ Safari หรือ Chrome รุ่นปัจจุบัน");
      const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
      const chunks = [];
      let total = 0;
      while (true) {
        const {done,value} = await reader.read();
        if (done) break;
        total += value.length;
        if (total > file.expanded) { await reader.cancel(); throw fail(); }
        chunks.push(decoder.decode(value,{stream:true}));
      }
      if (total !== file.expanded) throw fail();
      chunks.push(decoder.decode());
      xml = chunks.join("");
    } else throw fail();
    const doc = new DOMParser().parseFromString(xml,"application/xml");
    if (doc.getElementsByTagName("parsererror").length) throw fail();
    return doc;
  }};
}
