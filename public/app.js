const canvas = document.querySelector("#city");
const context = canvas.getContext("2d");
const stats = document.querySelector("#stats");
const findings = document.querySelector("#findings");
const directory = document.querySelector("#directory");
const riskColor = { breach: "#ff5d73", watch: "#e6b84d", clear: "#1f6f62" };
let city = { buildings: [], roads: [], stats: {} };
let repairs = [];
let selected = null;
let camera = { x: 0, y: 180, z: 0, drag: null };

function project(x, y, z) {
  const depth = 520 / (520 + z + camera.z);
  return [canvas.width / 2 + (x + camera.x) * depth, canvas.height * .72 - (y - camera.y) * depth * .45, depth];
}

function draw() {
  canvas.width = canvas.clientWidth * devicePixelRatio;
  canvas.height = canvas.clientHeight * devicePixelRatio;
  context.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  const sky = context.createLinearGradient(0, 0, 0, height);
  sky.addColorStop(0, "#07131a");
  sky.addColorStop(.55, "#08110d");
  sky.addColorStop(1, "#020303");
  context.fillStyle = sky;
  context.fillRect(0, 0, width, height);
  const byId = new Map(city.buildings.map((building) => [building.id, building]));
  const roads = city.roads.flatMap((road) => {
    const from = byId.get(road.from);
    const to = byId.get(road.to);
    return from && to ? [{ ...road, from, to, depth: (from.z + to.z) / 2 }] : [];
  }).sort((left, right) => right.depth - left.depth);
  for (const road of roads) {
    const [x1, y1] = project(road.from.x, 0, road.from.z);
    const [x2, y2] = project(road.to.x, 0, road.to.z);
    context.lineWidth = road.kind === "import" ? 3 : 1.5;
    context.strokeStyle = road.kind === "import" ? "rgba(61,255,226,.72)" : "rgba(230,184,77,.45)";
    context.beginPath();
    context.moveTo(x1, y1);
    context.lineTo(x2, y2);
    context.stroke();
  }
  const ordered = [...city.buildings].sort((left, right) => right.z - left.z);
  for (const building of ordered) {
    const [x, y, depth] = project(building.x, 0, building.z);
    const w = 28 * depth;
    const h = building.height * 2.2 * depth;
    context.fillStyle = riskColor[building.risk] ?? riskColor.clear;
    context.globalAlpha = selected?.id === building.id ? 1 : .88;
    context.fillRect(x - w / 2, y - h, w, h);
    context.strokeStyle = selected?.id === building.id ? "#f4fff8" : building.risk === "clear" ? "#3dffe2" : "#fff6";
    context.lineWidth = selected?.id === building.id ? 2 : 1;
    context.strokeRect(x - w / 2, y - h, w, h);
    context.globalAlpha = 1;
    building.screen = { x: x - w / 2, y: y - h, w, h };
  }
}

function repairFor(building) {
  return repairs.find((repair) => repair.buildingId === building?.id || repair.file === building?.path);
}

function select(building) {
  selected = building ?? null;
  document.querySelector("#building-name").textContent = building?.path ?? "No building selected";
  document.querySelector("#building-detail").textContent = building ? `${building.language} · ${building.lines} lines · ${building.district} district · ${building.risk}` : "";
  findings.replaceChildren(...(building?.findings?.length ? building.findings : ["No findings."]).map((finding) => {
    const item = document.createElement("li");
    item.textContent = finding;
    item.className = finding.startsWith("critical") ? "breach" : finding.startsWith("debt") || finding.startsWith("risk") ? "watch" : "";
    return item;
  }));
  const repair = repairFor(building);
  document.querySelector("#patch-status").textContent = repair ? `${repair.status} · ${repair.action}${repair.branch ? ` · ${repair.branch}` : ""}` : "No patch proposed for this building.";
  document.querySelector("#patch").textContent = repair?.proposal || (repair ? repair.evidence : "Clear buildings are left untouched.");
  for (const button of directory.querySelectorAll("button")) button.classList.toggle("selected", button.dataset.id === building?.id);
  draw();
}

canvas.onpointerdown = (event) => { camera.drag = [event.clientX, event.clientY, camera.x, camera.z]; };
canvas.onpointerup = (event) => {
  if (camera.drag && Math.hypot(event.clientX - camera.drag[0], event.clientY - camera.drag[1]) < 4) {
    const bounds = canvas.getBoundingClientRect();
    const hit = city.buildings.find((building) => building.screen && event.clientX - bounds.left >= building.screen.x && event.clientX - bounds.left <= building.screen.x + building.screen.w && event.clientY - bounds.top >= building.screen.y && event.clientY - bounds.top <= building.screen.y + building.screen.h);
    if (hit) select(hit);
  }
  camera.drag = null;
};
canvas.onpointermove = (event) => {
  if (!camera.drag) return;
  camera.x = camera.drag[2] + (event.clientX - camera.drag[0]) * 1.4;
  camera.z = camera.drag[3] - (event.clientY - camera.drag[1]) * 1.4;
  draw();
};

function renderDirectory() {
  const buttons = [...city.buildings].sort((left, right) => left.path.localeCompare(right.path)).map((building) => {
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.id = building.id;
    button.className = building.risk;
    button.textContent = building.path;
    button.addEventListener("click", () => select(building));
    item.append(button);
    return item;
  });
  directory.replaceChildren(...buttons);
}

async function load() {
  city = await fetch("/api/city").then((response) => response.json());
  const shift = await fetch("/api/shift").then((response) => response.json());
  repairs = Array.isArray(shift.repairs) ? shift.repairs : [];
  const entries = [["FILES", city.stats.files], ["LINES", city.stats.lines], ["BREACHES", city.stats.breaches], ["DISTRICTS", city.stats.districts]];
  stats.replaceChildren(...entries.flatMap(([name, value]) => {
    const term = document.createElement("dt");
    const detail = document.createElement("dd");
    term.textContent = name;
    detail.textContent = value ?? "–";
    detail.className = name === "BREACHES" && value ? "breach" : "clear";
    return [term, detail];
  }));
  document.querySelector("#report").textContent = await fetch("/api/report").then((response) => response.text());
  document.querySelector("#log").textContent = await fetch("/api/log").then((response) => response.text());
  renderDirectory();
  draw();
}

addEventListener("resize", draw);
void load();
