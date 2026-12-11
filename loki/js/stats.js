/**
 * Polttoainetilastot: tankkaustapahtumat (Events), matkat (Path) ja lampotila (Open-Meteo).
 * Laskenta on puhdasta logiikkaa (FuelStats.compute), piirto Chart.js:lla.
 */
var FuelStats = (function() {

	var CHART_JS_URL = "https://cdn.jsdelivr.net/npm/chart.js@4.4.7/dist/chart.umd.min.js";
	var MIN_BASELINE_HOURS = 5;
	var WARM_TEMP = 14;
	var MAX_SCATTER_DAYS = 30;
	var CRUISE_GAP_DAYS = 4;
	var YEAR_COLORS = ["#6B7078", "#8A9099", "#1428D4", "#2F4BFF", "#0066FF", "#00BFFF", "#B478FF", "#FF00FF", "#FF0055", "#EFC83D"];
	var charts = [];

	function num(v) {
		if (v === null || v === undefined || v === "") return null;
		var n = parseFloat(String(v).replace(",", "."));
		return isFinite(n) ? n : null;
	}

	function parseTime(s) {
		return new Date(String(s).replace(" ", "T"));
	}

	function dayKey(s) {
		return String(s).slice(0, 10);
	}

	function dayNumber(key) {
		var p = key.split("-");
		return Math.round(Date.UTC(+p[0], +p[1] - 1, +p[2]) / 86400000);
	}

	/* Paivan numero vuoden sisalla (yhteinen ei-karkausvuosi, jotta vuodet ovat vertailukelpoisia) */
	function dayOfYear(key) {
		var p = key.split("-");
		return Math.round((Date.UTC(2001, +p[1] - 1, +p[2]) - Date.UTC(2001, 0, 1)) / 86400000);
	}

	function doyLabel(doy) {
		var d = new Date(Date.UTC(2001, 0, 1) + Math.round(doy) * 86400000);
		return d.getUTCDate() + "." + (d.getUTCMonth() + 1) + ".";
	}

	function median(values) {
		if (!values.length) return null;
		var a = values.slice().sort(function(x, y) { return x - y; });
		var m = Math.floor(a.length / 2);
		return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
	}

	function sum(items, fn) {
		var t = 0;
		for (var i = 0; i < items.length; i++) t += fn(items[i]);
		return t;
	}

	function linearFit(points) {
		var n = points.length;
		if (n < 3) return null;
		var sx = 0, sy = 0, sxx = 0, sxy = 0;
		for (var i = 0; i < n; i++) {
			sx += points[i].x; sy += points[i].y;
			sxx += points[i].x * points[i].x; sxy += points[i].x * points[i].y;
		}
		var den = n * sxx - sx * sx;
		if (den === 0) return null;
		var slope = (n * sxy - sx * sy) / den;
		return { slope: slope, intercept: (sy - slope * sx) / n };
	}

	function meanTemp(temps, fromKey, toKey) {
		if (!temps) return null;
		var from = dayNumber(fromKey), to = dayNumber(toKey), t = 0, n = 0;
		for (var d = from; d <= to; d++) {
			var key = new Date(d * 86400000).toISOString().slice(0, 10);
			if (typeof temps[key] === "number") { t += temps[key]; n++; }
		}
		return n > 0 ? t / n : null;
	}

	function compute(events, paths, temps) {
		var fuel = [];
		for (var i = 0; i < (events || []).length; i++) {
			var e = events[i];
			var amount = num(e.Amount);
			if (e.Type !== "Fuel" || !amount || amount <= 0) continue;
			fuel.push({
				time: parseTime(e.Timestamp), key: dayKey(e.Timestamp), year: +String(e.Timestamp).slice(0, 4),
				amount: amount, price: num(e.Price), meter: num(e.EngineHourMeter),
				lat: num(e.Lat), lon: num(e.Lon)
			});
		}
		fuel.sort(function(a, b) { return a.time - b.time; });

		var visiblePaths = [];
		for (var p = 0; p < (paths || []).length; p++) {
			var path = paths[p];
			if (String(path.Group) === "1" || !path.Start) continue;
			visiblePaths.push({ start: parseTime(path.Start), startKey: dayKey(path.Start), endKey: dayKey(path.End || path.Start), distance: num(path.Distance) || 0 });
		}

		/* Tankkausvali: tankattu maara = edellisen tankkauksen jalkeen kulutettu maara */
		var intervals = [];
		for (var k = 1; k < fuel.length; k++) {
			var prev = fuel[k - 1], cur = fuel[k];
			if (prev.meter === null || cur.meter === null) continue;
			var hours = cur.meter - prev.meter;
			if (hours <= 0) continue;
			var days = Math.max(1, dayNumber(cur.key) - dayNumber(prev.key));
			var nm = 0;
			for (var q = 0; q < visiblePaths.length; q++) {
				if (visiblePaths[q].start >= prev.time && visiblePaths[q].start < cur.time) nm += visiblePaths[q].distance;
			}
			intervals.push({
				fromKey: prev.key, toKey: cur.key, year: cur.year, month: +cur.key.slice(5, 7),
				hours: hours, days: days, litres: cur.amount, eur: cur.price,
				lph: cur.amount / hours, nm: nm, temp: meanTemp(temps, prev.key, cur.key)
			});
		}

		/* Moottorin perustason kulutus: lampimien jaksojen mediaani, jolloin lammitin ei ole kaytossa */
		var warm = [];
		for (var w = 0; w < intervals.length; w++) {
			var iv = intervals[w];
			var isWarm = iv.temp !== null ? iv.temp >= WARM_TEMP : (iv.month >= 6 && iv.month <= 8);
			if (isWarm && iv.hours >= MIN_BASELINE_HOURS) warm.push(iv.lph);
		}
		var baseline = median(warm);
		if (baseline === null) {
			var all = [];
			for (var a = 0; a < intervals.length; a++) if (intervals[a].hours >= MIN_BASELINE_HOURS) all.push(intervals[a].lph);
			all.sort(function(x, y) { return x - y; });
			baseline = all.length ? median(all.slice(0, Math.max(1, Math.ceil(all.length / 4)))) : null;
		}

		for (var b = 0; b < intervals.length; b++) {
			var v = intervals[b];
			v.engineL = baseline === null ? v.litres : Math.min(v.litres, baseline * v.hours);
			v.heaterL = v.litres - v.engineL;
		}

		/* Vuosikohtaiset yhteenvedot */
		var yearMap = {};
		function yearRow(y) {
			if (!yearMap[y]) yearMap[y] = { year: y, litres: 0, eur: 0, fills: 0, hours: 0, intervalLitres: 0, engineL: 0, heaterL: 0, nm: 0 };
			return yearMap[y];
		}
		fuel.forEach(function(f) {
			var r = yearRow(f.year);
			r.litres += f.amount; r.eur += f.price || 0; r.fills++;
		});
		intervals.forEach(function(iv2) {
			var r = yearRow(iv2.year);
			r.hours += iv2.hours; r.intervalLitres += iv2.litres; r.engineL += iv2.engineL; r.heaterL += iv2.heaterL; r.nm += iv2.nm;
		});
		var years = Object.keys(yearMap).map(function(y) { return yearMap[y]; }).sort(function(x, y) { return x.year - y.year; });
		years.forEach(function(r) {
			r.lph = r.hours > 0 ? r.intervalLitres / r.hours : null;
			r.lpnm = r.nm > 0 ? r.intervalLitres / r.nm : null;
			r.eurPerHour = r.hours > 0 ? sum(intervals.filter(function(i2) { return i2.year === r.year; }), function(i2) { return i2.eur || 0; }) / r.hours : null;
		});

		/* Kumulatiivinen kulutus kauden aikana */
		var cumulative = {};
		var running = {};
		fuel.forEach(function(f) {
			running[f.year] = (running[f.year] || 0) + f.amount;
			(cumulative[f.year] = cumulative[f.year] || []).push({ x: dayOfYear(f.key), y: Math.round(running[f.year] * 10) / 10 });
		});

		/* Kausi matkoista: ensimmainen ja viimeinen matka vuodessa */
		var seasonMap = {};
		visiblePaths.forEach(function(vp) {
			var y = +vp.startKey.slice(0, 4);
			var s = seasonMap[y] = seasonMap[y] || { year: y, startKey: vp.startKey, endKey: vp.endKey, nm: 0, trips: 0 };
			if (vp.startKey < s.startKey) s.startKey = vp.startKey;
			if (vp.endKey > s.endKey) s.endKey = vp.endKey;
			s.nm += vp.distance; s.trips++;
		});
		var seasons = Object.keys(seasonMap).map(function(y) {
			var s = seasonMap[y];
			s.startDoy = dayOfYear(s.startKey); s.endDoy = dayOfYear(s.endKey);
			s.nights = 0; s.cruises = 0;
			return s;
		}).sort(function(x, y) { return x.year - y.year; });

		/* Yot veneella: perakkaiset matkat (tauko enintaan CRUISE_GAP_DAYS) muodostavat risteilyn, jonka yot ovat alku- ja loppupaivan erotus */
		var byStart = visiblePaths.slice().sort(function(x, y) { return x.start - y.start; });
		var cruise = null;
		function closeCruise() {
			if (!cruise) return;
			var s2 = seasonMap[+cruise.startKey.slice(0, 4)];
			s2.nights += dayNumber(cruise.endKey) - dayNumber(cruise.startKey);
			s2.cruises++;
		}
		byStart.forEach(function(vp2) {
			if (cruise && dayNumber(vp2.startKey) - dayNumber(cruise.endKey) <= CRUISE_GAP_DAYS) {
				if (vp2.endKey > cruise.endKey) cruise.endKey = vp2.endKey;
			} else {
				closeCruise();
				cruise = { startKey: vp2.startKey, endKey: vp2.endKey };
			}
		});
		closeCruise();

		var scatter = [];
		intervals.forEach(function(iv3) {
			if (iv3.temp !== null && iv3.days <= MAX_SCATTER_DAYS) scatter.push({ x: Math.round(iv3.temp * 10) / 10, y: Math.round(iv3.heaterL / iv3.days * 100) / 100, year: iv3.year });
		});

		return {
			fuel: fuel, intervals: intervals, baseline: baseline, years: years, cumulative: cumulative,
			seasons: seasons, scatter: scatter, scatterFit: linearFit(scatter),
			prices: fuel.filter(function(f) { return f.price; }).map(function(f) { return { x: f.key, y: Math.round(f.price / f.amount * 100) / 100 }; })
		};
	}

	/* ---- Lampotila (Open-Meteo, paivakeskilampotila) ---- */
	function fetchTemps(fuel) {
		var located = null;
		for (var i = fuel.length - 1; i >= 0; i--) {
			if (fuel[i].lat && fuel[i].lon) { located = fuel[i]; break; }
		}
		if (!located || fuel.length < 2) return Promise.resolve(null);
		var limit = new Date(Date.now() - 4 * 86400000).toISOString().slice(0, 10);
		var start = fuel[0].key;
		var end = fuel[fuel.length - 1].key < limit ? fuel[fuel.length - 1].key : limit;
		if (end < start) return Promise.resolve(null);
		var q = "https://archive-api.open-meteo.com/v1/archive?latitude=" + located.lat.toFixed(3) + "&longitude=" + located.lon.toFixed(3) +
			"&start_date=" + start + "&end_date=" + end + "&daily=temperature_2m_mean&timezone=Europe%2FHelsinki";
		return fetch(q).then(function(r) { return r.ok ? r.json() : null; }).then(function(j) {
			if (!j || !j.daily || !j.daily.time) return null;
			var map = {};
			for (var d = 0; d < j.daily.time.length; d++) {
				if (typeof j.daily.temperature_2m_mean[d] === "number") map[j.daily.time[d]] = j.daily.temperature_2m_mean[d];
			}
			return map;
		}).catch(function() { return null; });
	}

	function loadChartJs() {
		if (window.Chart) return Promise.resolve();
		return new Promise(function(resolve, reject) {
			var s = document.createElement("script");
			s.src = CHART_JS_URL;
			s.onload = resolve;
			s.onerror = function() { reject(new Error("Chart.js ei latautunut")); };
			document.head.appendChild(s);
		});
	}

	/* ---- Piirto ---- */
	function fmt(n, d) {
		if (n === null || n === undefined || !isFinite(n)) return "–";
		return n.toLocaleString("fi-FI", { minimumFractionDigits: d === undefined ? 1 : d, maximumFractionDigits: d === undefined ? 1 : d });
	}

	function yearColor(year, years) {
		/* Uusin vuosi saa aina viimeisen (korostetun) varin */
		var fromEnd = years.length - 1 - years.indexOf(year);
		return YEAR_COLORS[((YEAR_COLORS.length - 1 - fromEnd) % YEAR_COLORS.length + YEAR_COLORS.length) % YEAR_COLORS.length];
	}

	function kpi(label, value, sub) {
		return '<div class="stats-kpi"><div class="stats-kpi-label">' + label + '</div><div class="stats-kpi-value">' + value + '</div><div class="stats-kpi-sub">' + (sub || "") + "</div></div>";
	}

	function delta(cur, prev, unit, d) {
		if (cur === null || prev === null || !prev) return "";
		var diff = cur - prev;
		return (diff >= 0 ? "+" : "−") + fmt(Math.abs(diff), d) + " " + unit + " ed. vuodesta";
	}

	function chartBlock(id, title, note) {
		return '<div class="stats-card"><h3>' + title + '</h3><div class="stats-canvas"><canvas id="' + id + '"></canvas></div>' + (note ? '<div class="stats-note">' + note + "</div>" : "") + "</div>";
	}

	function addChart(id, config) {
		charts.push(new Chart(document.getElementById(id), config));
	}

	function render(result, hasTemps) {
		var r = result;
		var yearNums = r.years.map(function(y) { return y.year; });
		var cur = r.years[r.years.length - 1];
		var prev = r.years.length > 1 ? r.years[r.years.length - 2] : null;
		var html = "";
		var curSeason = null;
		r.seasons.forEach(function(s) { if (cur && s.year === cur.year) curSeason = s; });

		if (cur) {
			html += '<div class="stats-kpis">' +
				kpi("Kausi " + cur.year + ": litrat", fmt(cur.litres, 0) + " l", prev ? delta(cur.litres, prev.litres, "l", 0) : "") +
				kpi("Kustannus", fmt(cur.eur, 0) + " €", prev ? delta(cur.eur, prev.eur, "€", 0) : "") +
				kpi("Moottoritunnit", fmt(cur.hours, 1) + " h", prev ? delta(cur.hours, prev.hours, "h", 1) : "") +
				kpi("Keskikulutus", fmt(cur.lph, 2) + " l/h", prev ? delta(cur.lph, prev.lph, "l/h", 2) : "") +
				kpi("Moottorin peruskulutus", fmt(r.baseline, 2) + " l/h", "lämpimien jaksojen mediaani") +
				kpi("Lämmittimen osuus", cur.intervalLitres > 0 ? fmt(cur.heaterL / cur.intervalLitres * 100, 0) + " %" : "–", fmt(cur.heaterL, 0) + " l kaudella " + cur.year) +
				kpi("Yöt veneellä", curSeason ? curSeason.nights : "–", curSeason ? "kaudella " + cur.year + ", " + curSeason.cruises + " reissua" : "") +
				"</div>";
		}

		html += '<div class="stats-grid">' +
			chartBlock("stats-c-year", "Vuosivertailu: litrat ja l/h") +
			chartBlock("stats-c-split", "Moottori ja lämmitin vuosittain (litrat)", "Lämmitin = tankattu määrä − moottorin peruskulutus × tunnit.") +
			chartBlock("stats-c-lph", "Kulutus tankkausvälillä (l/h)", "Katkoviiva on moottorin peruskulutus.") +
			chartBlock("stats-c-cum", "Kertynyt kulutus kauden aikana (l)") +
			chartBlock("stats-c-season", "Kausi matkojen mukaan") +
			chartBlock("stats-c-nights", "Yöt veneellä vuosittain", "Peräkkäiset matkat (tauko enintään " + CRUISE_GAP_DAYS + " vrk) lasketaan yhdeksi reissuksi; yöt = reissun alku- ja loppupäivän erotus.") +
			chartBlock("stats-c-eurh", "Kustannus vuosittain (€/h ja €/l)") +
			chartBlock("stats-c-price", "Polttoaineen hinta (€/l)") +
			(hasTemps ? chartBlock("stats-c-temp", "Lämmityslitrat vuorokaudessa vs. lämpötila", "Tankkausvälit enintään " + MAX_SCATTER_DAYS + " vrk. Lämpötila: Open-Meteo, välin keskiarvo.") : "") +
			"</div>";

		html += '<div class="stats-card"><h3>Tankkausvälit</h3><div class="stats-table-wrap"><table class="stats-table"><thead><tr>' +
			"<th>Väli</th><th>Tunnit</th><th>Litrat</th><th>l/h</th><th>Lämmitin l</th><th>Mailit</th><th>l/nm</th><th>°C</th></tr></thead><tbody>";
		for (var i = r.intervals.length - 1; i >= 0; i--) {
			var iv = r.intervals[i];
			html += "<tr><td>" + iv.fromKey.slice(5).replace("-", ".") + ". – " + iv.toKey.slice(8) + "." + iv.toKey.slice(5, 7) + "." + iv.toKey.slice(0, 4) + "</td><td>" + fmt(iv.hours) + "</td><td>" + fmt(iv.litres) +
				"</td><td>" + fmt(iv.lph, 2) + "</td><td>" + fmt(iv.heaterL) + "</td><td>" + fmt(iv.nm, 0) + "</td><td>" + (iv.nm > 0 ? fmt(iv.litres / iv.nm, 2) : "–") + "</td><td>" + fmt(iv.temp) + "</td></tr>";
		}
		html += "</tbody></table></div></div>";

		document.getElementById("stats-body").innerHTML = html;
		destroyCharts();

		var grid = "rgba(255,255,255,0.08)";
		Chart.defaults.color = "#A6A9AD";
		Chart.defaults.borderColor = "#383B3F";
		Chart.defaults.plugins.tooltip.backgroundColor = "#1B1D1F";
		Chart.defaults.plugins.tooltip.borderColor = "#383B3F";
		Chart.defaults.plugins.tooltip.borderWidth = 1;
		Chart.defaults.font.family = "'Lato', system-ui, sans-serif";

		addChart("stats-c-year", {
			data: {
				labels: yearNums,
				datasets: [
					{ type: "bar", label: "Litrat", data: r.years.map(function(y) { return Math.round(y.litres); }), 					backgroundColor: "#00BFFF", yAxisID: "y", order: 2 },
										{ type: "line", label: "l/h", data: r.years.map(function(y) { return y.lph === null ? null : Math.round(y.lph * 100) / 100; }), borderColor: "#EFC83D", backgroundColor: "#EFC83D", yAxisID: "y2", tension: 0.25, order: 1 }
				]
			},
			options: { maintainAspectRatio: false, scales: { y: { title: { display: true, text: "litraa" }, grid: { color: grid } }, y2: { position: "right", title: { display: true, text: "l/h" }, grid: { drawOnChartArea: false } } } }
		});

		addChart("stats-c-split", {
			type: "bar",
			data: {
				labels: yearNums,
				datasets: [
					{ label: "Moottori", data: r.years.map(function(y) { return Math.round(y.engineL); }), backgroundColor: "#0066FF" },
					{ label: "Lämmitin", data: r.years.map(function(y) { return Math.round(y.heaterL); }), backgroundColor: "#FF0055" }
				]
			},
			options: { maintainAspectRatio: false, scales: { x: { stacked: true }, y: { stacked: true, grid: { color: grid } } } }
		});

		var lphDatasets = [{ type: "line", label: "l/h", data: r.intervals.map(function(iv) { return Math.round(iv.lph * 100) / 100; }), borderColor: "#EFC83D", backgroundColor: "#EFC83D", pointRadius: 3, tension: 0.15 }];
		if (r.baseline !== null) {
			lphDatasets.push({ type: "line", label: "Perustaso", data: r.intervals.map(function() { return Math.round(r.baseline * 100) / 100; }), borderColor: "#FF0055", borderDash: [6, 4], pointRadius: 0 });
		}
		addChart("stats-c-lph", {
			data: { labels: r.intervals.map(function(iv) { return iv.toKey; }), datasets: lphDatasets },
			options: { maintainAspectRatio: false, scales: { x: { ticks: { maxTicksLimit: 8 } }, y: { title: { display: true, text: "l/h" }, grid: { color: grid } } } }
		});

		addChart("stats-c-cum", {
			type: "line",
			data: {
				datasets: yearNums.filter(function(y) { return r.cumulative[y]; }).map(function(y, idx) {
					var color = yearColor(y, yearNums);
					return { label: String(y), data: [{ x: 0, y: 0 }].concat(r.cumulative[y]), borderColor: color, backgroundColor: color, borderWidth: y === cur.year ? 3 : 1.5, pointRadius: 2, tension: 0 };
				})
			},
			options: { maintainAspectRatio: false, parsing: false, scales: { x: { type: "linear", min: 90, max: 305, ticks: { stepSize: 30, callback: function(v) { return doyLabel(v); } } }, y: { grid: { color: grid } } }, plugins: { tooltip: { callbacks: { title: function(items) { return doyLabel(items[0].parsed.x); } } } } }
		});

		addChart("stats-c-season", {
			type: "bar",
			data: {
				labels: r.seasons.map(function(s) { return s.year; }),
				datasets: [{ label: "Kausi", data: r.seasons.map(function(s) { return [s.startDoy, s.endDoy]; }), backgroundColor: "#00BFFF" }]
			},
			options: {
				maintainAspectRatio: false, indexAxis: "y",
				scales: { x: { min: 90, max: 305, ticks: { stepSize: 30, callback: function(v) { return doyLabel(v); } } } },
				plugins: { legend: { display: false }, tooltip: { callbacks: { label: function(ctx) { var s = r.seasons[ctx.dataIndex]; return doyLabel(s.startDoy) + " – " + doyLabel(s.endDoy) + " (" + s.trips + " matkaa, " + s.nights + " yötä, " + fmt(s.nm, 0) + " nm)"; } } } }
			}
		});

		addChart("stats-c-nights", {
			type: "bar",
			data: {
				labels: r.seasons.map(function(s) { return s.year; }),
				datasets: [{ label: "Yöt", data: r.seasons.map(function(s) { return s.nights; }), backgroundColor: "#0066FF" }]
			},
			options: { maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true, grid: { color: grid } } } }
		});

		addChart("stats-c-eurh", {
			data: {
				labels: yearNums,
				datasets: [
					{ type: "bar", label: "€/h", data: r.years.map(function(y) { return y.eurPerHour === null ? null : Math.round(y.eurPerHour * 10) / 10; }), 					backgroundColor: "#EFC83D", yAxisID: "y", order: 2 },
										{ type: "line", label: "€/l", data: r.years.map(function(y) { return y.litres > 0 && y.eur > 0 ? Math.round(y.eur / y.litres * 100) / 100 : null; }), borderColor: "#FF0055", backgroundColor: "#FF0055", yAxisID: "y2", order: 1 }
				]
			},
			options: { maintainAspectRatio: false, scales: { y: { title: { display: true, text: "€/h" }, grid: { color: grid } }, y2: { position: "right", title: { display: true, text: "€/l" }, grid: { drawOnChartArea: false } } } }
		});

		addChart("stats-c-price", {
			type: "line",
			data: { labels: r.prices.map(function(p) { return p.x; }), datasets: [{ label: "€/l", data: r.prices.map(function(p) { return p.y; }), borderColor: "#FF0055", backgroundColor: "#FF0055", pointRadius: 3, tension: 0.15 }] },
			options: { maintainAspectRatio: false, scales: { x: { ticks: { maxTicksLimit: 8 } }, y: { grid: { color: grid } } }, plugins: { legend: { display: false } } }
		});

		if (hasTemps) {
			var yearsInScatter = yearNums.filter(function(y) { return r.scatter.some(function(s) { return s.year === y; }); });
			var tempSets = yearsInScatter.map(function(y) {
				var color = yearColor(y, yearNums);
				return { type: "scatter", label: String(y), data: r.scatter.filter(function(s) { return s.year === y; }), backgroundColor: color, borderColor: color };
			});
			if (r.scatterFit && r.scatter.length) {
				var xs = r.scatter.map(function(s) { return s.x; });
				var x0 = Math.min.apply(null, xs), x1 = Math.max.apply(null, xs);
				tempSets.push({ type: "line", label: "Trendi", data: [{ x: x0, y: r.scatterFit.slope * x0 + r.scatterFit.intercept }, { x: x1, y: r.scatterFit.slope * x1 + r.scatterFit.intercept }], borderColor: "#F1F1F1", borderDash: [6, 4], pointRadius: 0 });
			}
			addChart("stats-c-temp", {
				data: { datasets: tempSets },
				options: { maintainAspectRatio: false, parsing: false, scales: { x: { type: "linear", title: { display: true, text: "°C" } }, y: { beginAtZero: true, title: { display: true, text: "l / vrk" }, grid: { color: grid } } } }
			});
		}
	}

	function destroyCharts() {
		while (charts.length) charts.pop().destroy();
	}

	function setStatus(text) {
		document.getElementById("stats-body").innerHTML = '<div class="stats-status">' + text + "</div>";
	}

	function open() {
		document.getElementById("stats-overlay").style.display = "block";
		document.body.style.overflow = "hidden";
		setStatus("Ladataan tilastoja…");

		/* init-rajapinta palauttaa samassa vastauksessa tapahtumat ja matkat */
		var data = new Promise(function(resolve, reject) {
			corsRequest(url, "GET", headers, "", function(text) { resolve(JSON.parse(text)); }, reject);
		});

		Promise.all([data, loadChartJs()]).then(function(res) {
			var events = res[0] && res[0].events ? res[0].events : [];
			var paths = res[0] && res[0].paths ? res[0].paths : [];
			var first = compute(events, paths, null);
			if (first.fuel.length === 0) { setStatus("Tankkauksia ei löytynyt."); return; }
			return fetchTemps(first.fuel).then(function(temps) {
				render(compute(events, paths, temps), !!temps);
			});
		}).catch(function() {
			setStatus("Tilastojen lataus epäonnistui.");
		});
	}

	function close() {
		document.getElementById("stats-overlay").style.display = "none";
		document.body.style.overflow = "";
		destroyCharts();
	}

	return { compute: compute, open: open, close: close };
})();

if (typeof $ !== "undefined") {
	$(document).on("click", "#event-stats-open", FuelStats.open);
	$(document).on("click", "#stats-close", FuelStats.close);
}

if (typeof module !== "undefined") module.exports = FuelStats;
