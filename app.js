"use strict";

const $ = id => document.getElementById(id);
const cash = new Intl.NumberFormat("th-TH",{style:"currency",currency:"THB",minimumFractionDigits:0,maximumFractionDigits:2});
const dayFormat = new Intl.DateTimeFormat("th-TH",{day:"numeric",month:"short",year:"2-digit",timeZone:"Asia/Bangkok"});
const monthFormat = new Intl.DateTimeFormat("th-TH",{month:"long",year:"numeric",timeZone:"Asia/Bangkok"});
const timeFormat = new Intl.DateTimeFormat("th-TH",{hour:"2-digit",minute:"2-digit",second:"2-digit",timeZone:"Asia/Bangkok"});
const compact = new Intl.NumberFormat("th-TH",{notation:"compact",maximumFractionDigits:1});
const format = satang => cash.format(satang/100);
const atDay = date => new Date(date+"T12:00:00+07:00");
const channels = ["หน้าร้าน","LINE MAN","Grab","อื่น ๆ"];
const palette = ["#729aff","#f95b71","#58d6a8","#ae85fb"];
const pageSize = 10;
const driveScope = "https://www.googleapis.com/auth/drive.readonly";
const viewLabels = {all:"ทะเบียนรับ–จ่าย",income:"รายการรายรับ",expense:"รายการรายจ่าย",review:"รายการรอตรวจสอบ"};
const dialog = $("dialog");
let view = "all";
let page = 1;
let records = [];
let source = "demo";
let session = null;
let loading = false;
let lastSync = null;
let accountScript;
let trend = [];

function demoRows() {
  const today = new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Bangkok"}).format(new Date());
  const month = today.slice(0,7);
  const names = ["ขายหน้าร้าน","ยอดขาย LINE MAN","ยอดขาย Grab","รับอื่น","วัตถุดิบและค่าแรง"];
  const amounts = [2740,890,620,145,2200,1900,2450,3600,3090,2660,4200,3800,4000,4950];
  const rows = [];
  for (let day=1;day<=26;day++) {
    const base = amounts[(day-1)%amounts.length] + day*65;
    [base, Math.round(base*.25), Math.round(base*.17), day%4===0?120:0, Math.round(base*(.48+day%6*.051))]
      .forEach((amount,index) => {
        if (!amount) return;
        rows.push({id:"DEMO-"+day+"-"+(index+1),date:month+"-"+String(day).padStart(2,"0"),
          type:["ยอดขาย","ยอดขาย","ยอดขาย","รับอื่น","จ่ายดำเนินงาน"][index],
          category:[...channels,"วัตถุดิบ"][index],description:names[index],amount:amount*100,
          status:day===26&&index===4?"รอยืนยัน":"ยืนยันแล้ว",evidence:[]});
      });
  }
  return validateRows(rows);
}
function setStatus(label, style, detail) {
  $("source-status").className = "status " + (style ?? "");
  $("source-status").textContent = label;
  $("source-detail").textContent = detail;
}
function mode(next, data, name) {
  source = next;
  records = data;
  page = 1;
  const latest = data.map(row=>row.date).sort().at(-1);
  $("month").value = latest?.slice(0,7) ?? "";
  if (source === "demo") setStatus("ข้อมูลตัวอย่าง","","ข้อมูลตัวอย่างสำหรับดูหน้าตาและทดลองตัวกรอง");
  if (source === "local") setStatus("เปิดจากไฟล์ในเครื่อง","","ไฟล์ "+name+" · ข้อมูลตามเวลาที่บันทึกไฟล์");
  $("refresh").disabled = source !== "live";
  render();
}
function total(rows, test) {
  return rows.reduce((sum,row)=>sum+(test(row)?row.amount:0),0);
}
function output(id, amount, color=false) {
  const item = $(id);
  item.textContent = format(amount);
  if (color) item.className = amount < 0 ? "negative" : amount > 0 ? "positive" : "";
}
function summarize(rows) {
  const ready = rows.filter(row=>row.counted);
  const income = total(ready,row=>row.kind==="income");
  const expense = total(ready,row=>row.kind==="expense");
  const sales = total(ready,row=>row.type==="ยอดขาย");
  const profit = sales-total(ready,row=>["คืนเงินลูกค้า","จ่ายดำเนินงาน"].includes(row.type));
  output("income",income); output("expense",expense);
  output("profit",profit,true); output("net",income-expense,true); output("sales",sales);
  $("income-sub").textContent = "ยอดขาย "+format(sales)+" + รับอื่น";
  $("expense-sub").textContent = ready.filter(row=>row.kind==="expense").length+" รายการ รวมคืนเงิน";
  $("net-sub").textContent = "รายรับรวม − รายจ่ายรวม";

  let degree = 0;
  const segments = [];
  $("channels").replaceChildren();
  for (const [index,label] of channels.entries()) {
    const amount = total(ready,row=>row.type==="ยอดขาย" && (channels.slice(0,3).find(item=>item.toLowerCase()===row.category.toLowerCase())??"อื่น ๆ")===label);
    const share = sales ? amount/sales : 0;
    if (share) segments.push(palette[index]+" "+degree+"deg "+(degree+share*360)+"deg");
    degree += share*360;
    const item = document.createElement("li");
    const left = document.createElement("span");
    const dot = document.createElement("b");
    dot.style.background = palette[index];
    left.append(dot,label);
    const right = document.createElement("strong");
    right.textContent = Math.round(share*100)+"%";
    item.title = format(amount);
    item.append(left,right);
    $("channels").append(item);
  }
  $("donut").style.background = segments.length ? "conic-gradient("+segments.join(",")+")" : "";
  buildTrend(ready);
}

function buildTrend(rows) {
  const month = $("month").value;
  const byDate = new Map();
  const key = row => month ? row.date : row.date.slice(0,7);
  if (month) {
    const [year,index] = month.split("-").map(Number);
    const today = new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Bangkok"}).format(new Date());
    const lastDay = rows.reduce((last,row)=>Math.max(last,Number(row.date.slice(-2))),0);
    const days = today.startsWith(month)
      ? Math.max(Number(today.slice(-2)),lastDay) : new Date(Date.UTC(year,index,0)).getUTCDate();
    for (let day=1;day<=days;day++) byDate.set(month+"-"+String(day).padStart(2,"0"),[0,0]);
  }
  for (const row of rows) {
    const value = byDate.get(key(row)) ?? [0,0];
    value[row.kind==="income"?0:1] += row.amount;
    byDate.set(key(row),value);
  }
  trend = [...byDate].sort(([a],[b])=>a.localeCompare(b));
  $("chart-period").textContent = month ? monthFormat.format(atDay(month+"-01")) : "รายเดือน";
  drawTrend();
}
function drawTrend() {
  const canvas = $("trend");
  const width = canvas.clientWidth, height = canvas.clientHeight;
  if (!width || !height) return;
  const ratio = window.devicePixelRatio || 1;
  canvas.width = Math.round(width*ratio); canvas.height = Math.round(height*ratio);
  const ctx = canvas.getContext("2d");
  ctx.scale(ratio,ratio);
  const left=47, right=width-13, top=14, bottom=height-27;
  const max = trend.reduce((peak,[,value])=>Math.max(peak,...value),0);
  const step = Math.max(100,Math.ceil(max/4/100)*100);
  const x = n => trend.length===1 ? (left+right)/2 : left+n*(right-left)/Math.max(1,trend.length-1);
  const y = val => bottom-val*(bottom-top)/(step*4);
  ctx.font = "11px system-ui,sans-serif";
  for (let i=0;i<=4;i++) {
    ctx.strokeStyle="#2a2e3c";ctx.beginPath();ctx.moveTo(left,y(i*step));ctx.lineTo(right,y(i*step));ctx.stroke();
    ctx.fillStyle="#a6a8b6";ctx.textAlign="right";ctx.fillText(compact.format(i*step/100),left-7,y(i*step)+4);
  }
  if (!trend.length || !max) {
    ctx.fillStyle="#a6a8b6";ctx.textAlign="center";ctx.fillText("ยังไม่มีรายการที่นำมาคำนวณ",width/2,height/2);
    return;
  }
  const labelCount=Math.min(trend.length,width<360?4:7);
  for (let i=0;i<labelCount;i++) {
    const n=Math.round(i*(trend.length-1)/Math.max(1,labelCount-1));
    const value=trend[n][0];
    const label = value.length===10 ? Number(value.slice(-2)) : value.slice(5)+"/"+value.slice(2,4);
    ctx.fillStyle="#a6a8b6";ctx.textAlign="center";ctx.fillText(label,x(n),height-8);
  }
  for (const [index,stroke] of ["#7099ff","#fa5365"].entries()) {
    const points=trend.map(([,values],n)=>[x(n),y(values[index])]);
    const grad=ctx.createLinearGradient(0,top,0,bottom);
    grad.addColorStop(0,stroke+"60");grad.addColorStop(1,stroke+"03");
    ctx.beginPath(); ctx.moveTo(...points[0]);
    points.slice(1).forEach(point=>ctx.lineTo(...point));
    ctx.lineTo(points.at(-1)[0],bottom);ctx.lineTo(points[0][0],bottom);ctx.closePath();
    ctx.fillStyle=grad;ctx.fill();
    ctx.beginPath();ctx.moveTo(...points[0]);points.slice(1).forEach(point=>ctx.lineTo(...point));
    ctx.strokeStyle=stroke;ctx.lineWidth=2;ctx.stroke();
    const last=points.at(-1);ctx.beginPath();ctx.arc(last[0],last[1],3,0,Math.PI*2);ctx.fillStyle=stroke;ctx.fill();
  }
}

function render() {
  const month = $("month").value;
  const matchingPeriod = records.filter(row=>!month || row.date.startsWith(month) || (view==="review"&&!row.date));
  summarize(matchingPeriod);
  const query = $("query").value.trim().toLowerCase();
  const filtered = matchingPeriod
    .filter(row=>view==="all" || (view==="review" ? !row.counted && !["ยกเลิก","โอนภายใน"].includes(row.label) : row.kind===view))
    .filter(row=>[row.description,row.id,row.category,row.channel,row.type,row.label,row.reference].join(" ").toLowerCase().includes(query))
    .sort((a,b)=>b.date.localeCompare(a.date)||b.id.localeCompare(a.id));
  const pages = Math.max(1,Math.ceil(filtered.length/pageSize));
  page = Math.min(page,pages);
  $("ledger-title").textContent = viewLabels[view];
  $("row-count").textContent = filtered.length+" รายการ";
  $("page-number").textContent = page+" / "+pages;
  $("prev").disabled = page===1;
  $("next").disabled = page===pages;
  const body = $("rows");
  body.replaceChildren();
  for (const row of filtered.slice((page-1)*pageSize,page*pageSize)) {
    const tr = body.insertRow();
    tr.insertCell().textContent = row.date ? dayFormat.format(atDay(row.date)) : "—";
    const describe = tr.insertCell();
    describe.textContent = row.description || row.type || "—";
    const ref = document.createElement("small");
    ref.textContent = [row.id,row.channel].filter(Boolean).join(" · ");
    describe.append(ref);
    tr.insertCell().textContent = row.category || "—";
    const tag = document.createElement("span");
    tag.className = row.counted ? "tag ok" : "tag";
    tag.textContent = row.label;
    tr.insertCell().append(tag);
    const amount = tr.insertCell();
    amount.className = "money "+(row.counted?(row.kind==="expense"?"negative":"positive"):"");
    amount.textContent = row.amount===null?"—":(row.counted?(row.kind==="expense"?"−":"+"):"")+format(row.amount);
    const evidence = tr.insertCell();
    row.evidence.forEach((link,i)=>{
      const anchor=document.createElement("a");anchor.href=link;anchor.target="_blank";anchor.rel="noopener noreferrer";
      anchor.textContent="เปิด"+(row.evidence.length>1?" "+(i+1):"");evidence.append(anchor);
    });
    if (!row.evidence.length) evidence.textContent="—";
  }
  if (!filtered.length) {
    const cell=body.insertRow().insertCell();cell.colSpan=6;cell.className="empty";cell.textContent="ไม่พบรายการ";
  }
}

function getDriveId(raw) {
  if (/^[\w-]{15,}$/.test(raw)) return raw;
  try {
    const url=new URL(raw);
    if (url.protocol!=="https:" || url.hostname!=="drive.google.com") return "";
    const id=url.pathname.match(/\/file\/d\/([\w-]+)/)?.[1] ?? url.searchParams.get("id") ?? "";
    return /^[\w-]{15,}$/.test(id)?id:"";
  } catch { return ""; }
}
function loadGoogle() {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  if (accountScript) return accountScript;
  accountScript=new Promise((resolve,reject)=>{
    const script=document.createElement("script");
    script.src="https://accounts.google.com/gsi/client";
    script.async=true;
    script.onload=resolve;
    script.onerror=()=>{accountScript=null;script.remove();reject(new Error("โหลดระบบเข้าสู่ระบบ Google ไม่สำเร็จ"));};
    document.head.append(script);
  });
  return accountScript;
}
async function refresh() {
  if (!session || loading) return;
  const current=session;
  if (current.expires<=Date.now()) {
    setStatus("หมดเวลาเชื่อมต่อ","error","เชื่อม Google Drive อีกครั้งในเมนูตั้งค่า");
    return;
  }
  loading=true;
  $("refresh").disabled=true;
  try {
    const res=await fetch("https://www.googleapis.com/drive/v3/files/"+encodeURIComponent(current.file)+"?alt=media",{
      headers:{Authorization:"Bearer "+current.token},cache:"no-store",signal:AbortSignal.timeout(20000)
    });
    if (res.status===401) {current.expires=0;throw new Error("เซสชัน Google หมดอายุ กรุณาเชื่อมใหม่");}
    if (res.status===403 || res.status===404) throw new Error("เปิดไฟล์ไม่ได้ ตรวจสิทธิ์อ่านไฟล์และการเปิดใช้ Google Drive API");
    if (!res.ok) throw new Error("Google Drive ตอบกลับรหัส "+res.status);
    const rows=await readWorkbook(await res.arrayBuffer());
    if (session!==current) return;
    if (source!=="live") mode("live",rows);
    else {records=rows;render();}
    lastSync = new Date();
    setStatus("เชื่อม Google Drive","live","อ่านข้อมูลล่าสุด "+timeFormat.format(lastSync)+" น. · อัปเดตทุก 30 วินาที");
    $("connect-message").textContent="";
    if (dialog.open) dialog.close();
  } catch (error) {
    if (session!==current) return;
    const detail = lastSync ? " · ข้อมูลล่าสุด "+timeFormat.format(lastSync)+" น." : " · "+(source==="demo"?"กำลังแสดงข้อมูลตัวอย่าง":"กำลังแสดงข้อมูลจากไฟล์ในเครื่อง");
    setStatus("อัปเดตไม่สำเร็จ","error",error.message+detail);
    $("connect-message").textContent=error.message;
  } finally {
    loading=false;
    $("refresh").disabled=!session;
  }
}
function disconnect() {
  session=null;
  lastSync=null;
  $("connect-message").textContent="";
}
$("settings").onclick=()=>{
  dialog.showModal();
  loadGoogle().catch(error=>{$("connect-message").textContent=error.message;});
};
$("close").onclick=()=>dialog.close();
$("connection").onsubmit=async event=>{
  event.preventDefault();
  const client=$("client").value.trim(), file=getDriveId($("drive-file").value.trim());
  const message=$("connect-message");
  if (!client.endsWith(".apps.googleusercontent.com") || !file) {
    message.textContent="ตรวจ OAuth Client ID และใส่ลิงก์ไฟล์บัญชีสำเนา";
    return;
  }
  if (location.protocol==="file:") {
    message.textContent="เปิดเว็บผ่าน GitHub Pages หรือ localhost ก่อนเชื่อมบัญชี Google";
    return;
  }
  message.textContent="กำลังเปิดหน้าต่างอนุญาตการอ่านไฟล์";
  try {
    if (!window.google?.accounts?.oauth2) {
      await loadGoogle();
      message.textContent="โหลดระบบแล้ว กดเชื่อม Google Drive อีกครั้ง";
      return;
    }
    window.google.accounts.oauth2.initTokenClient({
      client_id:client,
      scope:driveScope,
      include_granted_scopes:false,
      callback:reply=>{
        if (!reply.access_token || (reply.scope && !reply.scope.split(" ").includes(driveScope))) {message.textContent="Google ยังไม่อนุญาตให้เปิดไฟล์";return;}
        disconnect();
        session={file,token:reply.access_token,expires:Date.now()+Number(reply.expires_in)*1000-15000};
        try { localStorage.setItem("14coffee-source",JSON.stringify({client,file})); } catch {}
        refresh();
      },
      error_callback:()=>{message.textContent="หน้าต่าง Google ถูกปิดหรือเปิดไม่ได้ ลองเชื่อมอีกครั้ง";},
    }).requestAccessToken({prompt:""});
  } catch (error) {message.textContent=error.message;}
};
$("local").onchange=async event=>{
  const file=event.target.files[0];
  if (!file) return;
  try {
    if (file.size>30*1024*1024) throw new Error("ไฟล์บัญชีมีขนาดเกิน 30 MB");
    const result=await readWorkbook(await file.arrayBuffer());
    disconnect();
    mode("local",result,file.name);
    dialog.close();
  } catch(error) {$("connect-message").textContent=error.message;}
  finally {event.target.value="";}
};
$("demo").onclick=()=>{disconnect();mode("demo",demoRows());dialog.close();};
$("refresh").onclick=refresh;
$("all-dates").onclick=()=>{$("month").value="";page=1;render();};
$("month").onchange=()=>{page=1;render();};
$("query").oninput=()=>{page=1;render();};
$("prev").onclick=()=>{page--;render();};
$("next").onclick=()=>{page++;render();};
for (const button of document.querySelectorAll("nav button")) {
  button.onclick=()=>{
    view=button.dataset.view;
    for (const item of document.querySelectorAll("nav button")) {
      item.classList.toggle("active",item===button);
      item.setAttribute("aria-pressed", String(item===button));
    }
    page=1;
    render();
    if(view!=="all") $("ledger").scrollIntoView({block:"nearest"});
  };
  button.setAttribute("aria-pressed",String(button.dataset.view==="all"));
}

try {
  const saved=JSON.parse(localStorage.getItem("14coffee-source")??"{}");
  $("client").value=saved.client??"";
  $("drive-file").value=saved.file??"";
} catch {}
mode("demo",demoRows());
new ResizeObserver(drawTrend).observe($("trend"));
setInterval(()=>{if(session && !document.hidden) refresh();},30000);
document.addEventListener("visibilitychange",()=>{if(session && !document.hidden) refresh();});
