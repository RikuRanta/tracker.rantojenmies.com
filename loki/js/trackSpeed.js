(function(window, document) {
	'use strict';

	var SPEED_CLASSES = [
		{min: 0, max: 3, color: '#080808', label: '0–3 kn'},
		{min: 3, max: 4, color: '#1428D4', label: '3–4 kn'},
		{min: 4, max: 5, color: '#0066FF', label: '4–5 kn'},
		{min: 5, max: 6, color: '#00BFFF', label: '5–6 kn'},
		{min: 6, max: 7, color: '#FF00FF', label: '6–7 kn'},
		{min: 7, max: Infinity, color: '#FF0055', label: '7+ kn'}
	];
	var track = null;
	var selectedPointIndex = -1;
	var chartMode = 'time';
	var chartFrame = 0;
	var averageSpeed = null;
	var rangeStartIndex = null;
	var rangeEndIndex = null;
	var activePointerId = null;
	var axisRange = {min: 0, max: 1};
	var chartPathCache = null;
	var isGroupTrack = false;
	var speedDataAvailable = false;
	var preferSpeedMode = true;
	var applySpeedMode = null;

	function validNumber(value) {
		if (value === null || value === undefined || value === '') return null;
		var number = Number(value);
		return isFinite(number) ? number : null;
	}

	function speedClass(speed) {
		if (speed === null || !isFinite(speed) || speed < 0) return null;
		for (var i = 0; i < SPEED_CLASSES.length; i++) {
			if (speed >= SPEED_CLASSES[i].min && speed < SPEED_CLASSES[i].max) return SPEED_CLASSES[i];
		}
		return SPEED_CLASSES[SPEED_CLASSES.length - 1];
	}

	function decodeKmlTrackData(encodedData, coordinates) {
		if (typeof encodedData !== 'string' || !Array.isArray(coordinates)) return null;
		var legs = encodedData.split('!');
		var records = legs.map(function(leg) { return leg.split(';'); });
		var recordCount = records.reduce(function(total, leg) { return total + leg.length; }, 0);
		if (recordCount !== coordinates.length) return null;

		var decoded = [];
		var coordinateIndex = 0;
		records.forEach(function(legRecords, legIndex) {
			var pointTimestamp = null;
			legRecords.forEach(function(record, recordIndex) {
				var values = record.split('|');
				if (values.length !== 2) {
					coordinateIndex++;
					return;
				}
				if (recordIndex === 0) {
					pointTimestamp = Date.parse(values[0].replace(' ', 'T'));
				} else {
					var deltaSeconds = Number(values[0]);
					if (!isFinite(deltaSeconds) || deltaSeconds < 0 || !isFinite(pointTimestamp)) {
						pointTimestamp = NaN;
					} else {
						pointTimestamp += deltaSeconds * 1000;
					}
				}
				if (!isFinite(pointTimestamp)) {
					coordinateIndex++;
					return;
				}
				var date = new Date(pointTimestamp);
				function pad(value) { return String(value).padStart(2, '0'); }
				var timestamp = date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) +
					' ' + pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds());
				var coordinate = coordinates[coordinateIndex];
				decoded.push({
					timestamp: timestamp,
					speed: values[1] === '' ? null : Number(values[1]),
					legId: String(legIndex),
					lon: coordinate && coordinate[0],
					lat: coordinate && coordinate[1]
				});
				coordinateIndex++;
			});
		});
		return decoded.length === coordinates.length ? decoded : null;
	}

	function distanceNm(a, b) {
		var radians = Math.PI / 180;
		var lat1 = a.lat * radians;
		var lat2 = b.lat * radians;
		var dLat = (b.lat - a.lat) * radians;
		var dLon = (b.lon - a.lon) * radians;
		var h = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
			Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
		return 3440.065 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
	}

	function inferGapSeconds(points) {
		var intervals = [];
		for (var i = 1; i < points.length; i++) {
			if (points[i].legId !== points[i - 1].legId) continue;
			var seconds = points[i].time - points[i - 1].time;
			if (seconds > 0 && seconds <= 600) intervals.push(seconds);
		}
		if (!intervals.length) return 90;
		intervals.sort(function(a, b) { return a - b; });
		return Math.max(30, intervals[Math.floor((intervals.length - 1) / 2)] * 3);
	}

	function smoothLeg(points, start, end) {
		var halfWindow = 22.5;
		var firstInWindow = start;
		for (var i = start; i <= end; i++) {
			if (points[i].speed === null) {
				points[i].smoothedSpeed = null;
				continue;
			}

			var windowStart = points[i].time - halfWindow;
			var windowEnd = points[i].time + halfWindow;
			while (firstInWindow <= end && points[firstInWindow].time < windowStart) firstInWindow++;
			var weightedSpeed = 0;
			var weightedSeconds = 0;
			for (var j = firstInWindow; j <= end && points[j].time <= windowEnd; j++) {
				if (points[j].speed === null) continue;
				var sampleStart = j === start ? points[j].time : (points[j - 1].time + points[j].time) / 2;
				var sampleEnd = j === end ? points[j].time : (points[j].time + points[j + 1].time) / 2;
				var overlap = Math.max(0, Math.min(windowEnd, sampleEnd) - Math.max(windowStart, sampleStart));
				if (overlap > 0) {
					weightedSpeed += points[j].speed * overlap;
					weightedSeconds += overlap;
				}
			}
			points[i].smoothedSpeed = weightedSeconds > 0 ? weightedSpeed / weightedSeconds : points[i].speed;
		}
	}

	function normalize(rawPoints) {
		var valid = [];
		(rawPoints || []).forEach(function(point, index) {
			var lat = validNumber(point.lat);
			var lon = validNumber(point.lon);
			var time = Date.parse(String(point.timestamp || '').replace(' ', 'T'));
			if (lat === null || lon === null || Math.abs(lat) > 90 || Math.abs(lon) > 180 || !isFinite(time)) return;
			var rawSpeed = validNumber(point.speed);
			var speed = rawSpeed;
			if (speed !== null && speed < 0) speed = null;
			valid.push({
				index: index,
				legId: String(point.legId || '0'),
				timestamp: String(point.timestamp),
				time: time / 1000,
				lat: lat,
				lon: lon,
				speed: speed,
				rawSpeed: rawSpeed,
				smoothedSpeed: null,
				distanceNm: 0
			});
		});

		var legOrder = {};
		valid.forEach(function(point, index) {
			if (typeof legOrder[point.legId] === 'undefined') legOrder[point.legId] = index;
		});
		valid.sort(function(a, b) {
			return legOrder[a.legId] - legOrder[b.legId] || a.time - b.time || a.index - b.index;
		});

		var deduped = [];
		var seen = {};
		valid.forEach(function(point) {
			var key = '$' + point.legId + '|' + point.time + '|' + point.lat + '|' + point.lon;
			if (seen[key]) return;
			seen[key] = true;
			deduped.push(point);
		});

		var gapSeconds = inferGapSeconds(deduped);
		var contiguous = [];
		var current = [];
		var cumulativeDistance = 0;
		deduped.forEach(function(point, index) {
			point._index = index;
			var previous = index > 0 ? deduped[index - 1] : null;
			// Leg boundaries are decided when the KML is generated; manual points may legitimately be far apart in time.
			var gap = previous && point.legId !== previous.legId;
			if (gap && current.length) {
				contiguous.push(current);
				current = [];
			}
			if (previous && !gap) cumulativeDistance += distanceNm(previous, point);
			point.distanceNm = cumulativeDistance;
			current.push(point);
		});
		if (current.length) contiguous.push(current);

		contiguous.forEach(function(segment) {
			var start = segment[0]._index;
			var end = start + segment.length - 1;
			for (var i = start + 1; i < end; i++) {
				var before = deduped[i - 1];
				var point = deduped[i];
				var after = deduped[i + 1];
				if (before.speed === null || point.speed === null || after.speed === null) continue;
				if (after.time - before.time > gapSeconds * 2) continue;
				var neighborMedian = (before.speed + after.speed) / 2;
				var neighborSpread = Math.abs(before.speed - after.speed);
				if (neighborSpread <= 2 && point.speed > neighborMedian + Math.max(8, neighborMedian * 2)) {
					point.speed = null;
				}
			}
			smoothLeg(deduped, start, end);
			segment.forEach(function(point) { point.speedClass = speedClass(point.smoothedSpeed); });
		});

		var buckets = SPEED_CLASSES.map(function(entry) {
			return {label: entry.label, color: entry.color, seconds: 0, percent: 0};
		});
		var knownSeconds = 0;
		var peakSpeed = null;
		var segments = [];
		var boundaries = [];
		var routeConnections = [];
		contiguous.forEach(function(points, segmentIndex) {
			if (segmentIndex > 0 && points.length) {
				boundaries.push(points[0]);
				var previousPoints = contiguous[segmentIndex - 1];
				if (previousPoints.length) {
					routeConnections.push({a: previousPoints[previousPoints.length - 1], b: points[0]});
				}
			}
			points.forEach(function(point) {
				if (point.smoothedSpeed !== null && (peakSpeed === null || point.smoothedSpeed > peakSpeed)) peakSpeed = point.smoothedSpeed;
			});
			for (var i = 0; i < points.length - 1; i++) {
				var seconds = points[i + 1].time - points[i].time;
				var speed = points[i].smoothedSpeed !== null && points[i + 1].smoothedSpeed !== null ?
					(points[i].smoothedSpeed + points[i + 1].smoothedSpeed) / 2 : null;
				var klass = speedClass(speed);
				segments.push({a: points[i], b: points[i + 1], speed: speed, speedClass: klass});
				if (klass && seconds > 0) {
					for (var bucketIndex = 0; bucketIndex < SPEED_CLASSES.length; bucketIndex++) {
						if (klass === SPEED_CLASSES[bucketIndex]) {
							buckets[bucketIndex].seconds += seconds;
							knownSeconds += seconds;
							break;
						}
					}
				}
			}
		});
		if (knownSeconds > 0) {
			buckets.forEach(function(bucket) { bucket.percent = bucket.seconds / knownSeconds * 100; });
		}
		var pointByIndex = Object.create(null);
		deduped.forEach(function(point) { pointByIndex[point.index] = point; });
		return {points: deduped, pointByIndex: pointByIndex, segments: segments, routeConnections: routeConnections, boundaries: boundaries, buckets: buckets, knownSeconds: knownSeconds, peakSpeed: peakSpeed, gapSeconds: gapSeconds};
	}

	function formatKn(value) {
		return value === null || !isFinite(value) ? '–' : value.toFixed(1).replace('.', ',') + ' kn';
	}

	function drawDistribution() {
		var container = document.getElementById('track-speed-distribution');
		if (!container) return;
		container.replaceChildren();
		if (!track || !track.knownSeconds) {
			var empty = document.createElement('p');
			empty.className = 'speed-empty';
			empty.textContent = 'Nopeustietoja ei saatavilla';
			container.appendChild(empty);
			return;
		}
		track.buckets.forEach(function(bucket) {
			var row = document.createElement('div');
			row.className = 'speed-bucket';
			var label = document.createElement('span');
			label.textContent = bucket.label;
			var rail = document.createElement('span');
			rail.className = 'speed-bucket-rail';
			var fill = document.createElement('span');
			fill.className = 'speed-bucket-fill';
			fill.style.width = bucket.percent.toFixed(2) + '%';
			fill.style.backgroundColor = bucket.color;
			rail.appendChild(fill);
			var value = document.createElement('span');
			value.textContent = bucket.percent.toFixed(0) + '%';
			row.append(label, rail, value);
			container.appendChild(row);
		});
	}

	function xValue(point) {
		return chartMode === 'distance' ? point.distanceNm : point.time;
	}

	function updateAxisRange() {
		if (!track || !track.points.length) {
			axisRange = {min: 0, max: 1};
			return;
		}
		var min = Infinity;
		var max = -Infinity;
		track.points.forEach(function(point) {
			var value = xValue(point);
			min = Math.min(min, value);
			max = Math.max(max, value);
		});
		axisRange = {min: min, max: max === min ? min + 1 : max};
	}

	function nearestPointAtX(value) {
		var low = 0;
		var high = track.points.length - 1;
		while (low < high) {
			var middle = Math.floor((low + high) / 2);
			if (xValue(track.points[middle]) < value) low = middle + 1;
			else high = middle;
		}
		if (low > 0 && Math.abs(xValue(track.points[low - 1]) - value) <= Math.abs(xValue(track.points[low]) - value)) {
			return track.points[low - 1];
		}
		return track.points[low];
	}

	function buildChartLines(pixelWidth) {
		var lines = [];
		var currentLine = [];
		var bucket = null;
		var previousSegment = null;
		var lastAddedIndex = null;

		function flushBucket() {
			if (!bucket) return;
			var samples = [bucket.first, bucket.minimum, bucket.maximum, bucket.last];
			samples.sort(function(a, b) { return xValue(a) - xValue(b) || a.index - b.index; });
			samples.forEach(function(point) {
				if (point.index === lastAddedIndex) return;
				currentLine.push(point);
				lastAddedIndex = point.index;
			});
			bucket = null;
		}

		function flushLine() {
			flushBucket();
			if (currentLine.length > 1) lines.push(currentLine);
			currentLine = [];
			lastAddedIndex = null;
			previousSegment = null;
		}

		function addPoint(point) {
			var pixel = Math.floor((xValue(point) - axisRange.min) / (axisRange.max - axisRange.min) * pixelWidth);
			if (bucket && bucket.pixel !== pixel) flushBucket();
			if (!bucket) {
				bucket = {pixel: pixel, first: point, minimum: point, maximum: point, last: point};
				return;
			}
			if (point.smoothedSpeed < bucket.minimum.smoothedSpeed) bucket.minimum = point;
			if (point.smoothedSpeed > bucket.maximum.smoothedSpeed) bucket.maximum = point;
			bucket.last = point;
		}

		track.segments.forEach(function(segment) {
			if (segment.a.smoothedSpeed === null || segment.b.smoothedSpeed === null) {
				flushLine();
				return;
			}
			if (previousSegment && previousSegment.b.index !== segment.a.index) flushLine();
			addPoint(segment.a);
			addPoint(segment.b);
			previousSegment = segment;
		});
		flushLine();
		return lines;
	}

	function drawChart() {
		var canvas = document.getElementById('track-speed-chart');
		if (!canvas || !track) return;
		var rect = canvas.getBoundingClientRect();
		var ratio = window.devicePixelRatio || 1;
		var width = Math.max(1, Math.floor(rect.width * ratio));
		var height = Math.max(1, Math.floor(rect.height * ratio));
		if (canvas.width !== width || canvas.height !== height) {
			canvas.width = width;
			canvas.height = height;
		}
		var context = canvas.getContext('2d');
		context.setTransform(ratio, 0, 0, ratio, 0, 0);
		var w = rect.width;
		var h = rect.height;
		context.clearRect(0, 0, w, h);
		var left = 38, right = 12, top = 14, bottom = 25;
		var chartWidth = Math.max(1, w - left - right);
		var chartHeight = Math.max(1, h - top - bottom);
		var maxSpeed = Math.max(8, averageSpeed === null ? 0 : Math.ceil(averageSpeed));
		var hasSpeed = false;
		track.points.forEach(function(point) {
			if (point.smoothedSpeed === null) return;
			hasSpeed = true;
			maxSpeed = Math.max(maxSpeed, Math.ceil(point.smoothedSpeed));
		});
		if (!hasSpeed) return;
		var minX = axisRange.min;
		var maxX = axisRange.max;
		function px(point) { return left + ((xValue(point) - minX) / (maxX - minX)) * chartWidth; }
		function py(point) { return top + chartHeight - (point.smoothedSpeed / maxSpeed) * chartHeight; }
		var cacheKey = [Math.ceil(chartWidth), chartMode, minX, maxX, maxSpeed].join('|');
		if (!chartPathCache || chartPathCache.key !== cacheKey) {
			chartPathCache = {key: cacheKey, lines: buildChartLines(Math.ceil(chartWidth))};
		}

		context.font = '11px system-ui, sans-serif';
		context.textBaseline = 'middle';
		context.fillStyle = '#A6A9AD';
		context.textAlign = 'left';
		context.fillText('SOG (kn)', left, 7);
		for (var tick = 0; tick <= maxSpeed; tick += Math.max(1, Math.ceil(maxSpeed / 4))) {
			var y = top + chartHeight - (tick / maxSpeed) * chartHeight;
			context.strokeStyle = '#45494F';
			context.lineWidth = 1;
			context.beginPath();
			context.moveTo(left, y);
			context.lineTo(w - right, y);
			context.stroke();
			context.fillStyle = '#A6A9AD';
			context.fillText(String(tick), 5, y);
		}
		context.save();
		context.strokeStyle = '#62666B';
		context.lineWidth = 1;
		context.setLineDash([3, 4]);
		track.boundaries.forEach(function(point) {
			var x = px(point);
			context.beginPath();
			context.moveTo(x, top);
			context.lineTo(x, top + chartHeight);
			context.stroke();
		});
		context.restore();

		if (rangeStartIndex !== null && rangeEndIndex !== null) {
			var rangeStartPoint = track.pointByIndex[rangeStartIndex];
			var rangeEndPoint = track.pointByIndex[rangeEndIndex];
			if (rangeStartPoint && rangeEndPoint) {
				var selectionStartX = Math.min(px(rangeStartPoint), px(rangeEndPoint));
				var selectionEndX = Math.max(px(rangeStartPoint), px(rangeEndPoint));
				context.fillStyle = 'rgba(239, 200, 61, 0.16)';
				context.fillRect(selectionStartX, top, Math.max(2, selectionEndX - selectionStartX), chartHeight);
			}
		}

		context.strokeStyle = '#EFC83D';
		context.lineWidth = 1.8;
		context.beginPath();
		chartPathCache.lines.forEach(function(line) {
			context.moveTo(px(line[0]), py(line[0]));
			for (var i = 1; i < line.length; i++) {
				context.lineTo(px(line[i]), py(line[i]));
			}
		});
		context.stroke();
		if (averageSpeed !== null && averageSpeed >= 0) {
			var averageY = top + chartHeight - (averageSpeed / maxSpeed) * chartHeight;
			context.save();
			context.strokeStyle = '#A6A9AD';
			context.lineWidth = 1;
			context.setLineDash([5, 4]);
			context.beginPath();
			context.moveTo(left, averageY);
			context.lineTo(w - right, averageY);
			context.stroke();
			context.restore();
		}
		if (selectedPointIndex >= 0) {
			var selected = track.pointByIndex[selectedPointIndex];
			if (selected && selected.smoothedSpeed !== null) {
				context.fillStyle = '#F1F1F1';
				context.beginPath();
				context.arc(px(selected), py(selected), 4, 0, Math.PI * 2);
				context.fill();
			}
		}
		context.fillStyle = '#A6A9AD';
		context.textAlign = 'left';
		var firstPoint = track.points[0];
		var lastPoint = track.points[track.points.length - 1];
		function axisLabel(point) {
			if (chartMode === 'distance') return point.distanceNm.toFixed(1).replace('.', ',') + ' NM';
			var date = new Date(point.time * 1000);
			return isGroupTrack ?
				date.toLocaleString('fi-FI', {day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit'}) :
				date.toLocaleTimeString('fi-FI', {hour: '2-digit', minute: '2-digit'});
		}
		context.textAlign = 'left';
		context.fillText(axisLabel(firstPoint), left, h - 9);
		context.textAlign = 'right';
		context.fillText(axisLabel(lastPoint), w - right, h - 9);
	}

	function selectPoint(index, origin) {
		if (!track) return;
		var point = track.pointByIndex[Number(index)];
		if (!point) return;
		selectedPointIndex = point.index;
		var detail = document.getElementById('track-speed-selection');
		if (detail) {
			detail.textContent = formatKn(point.smoothedSpeed) + ' · ' + point.timestamp + ' · ' + point.distanceNm.toFixed(1).replace('.', ',') + ' NM';
		}
		if (origin !== 'map' && window.navionics && window.navionics.highlightTrackPoint) {
			window.navionics.highlightTrackPoint(point.index);
		}
		scheduleChart();
	}

	function scheduleChart() {
		if (chartFrame) return;
		chartFrame = requestAnimationFrame(function() {
			chartFrame = 0;
			drawChart();
		});
	}

	function accept(rawPoints) {
		track = normalize(rawPoints);
		chartPathCache = null;
		selectedPointIndex = -1;
		rangeStartIndex = null;
		rangeEndIndex = null;
		isGroupTrack = String(document.querySelector('#path option:checked') && document.querySelector('#path option:checked').getAttribute('data-group')) === '1';
		chartMode = isGroupTrack ? 'distance' : 'time';
		updateAxisRange();
		document.querySelectorAll('[data-speed-axis]').forEach(function(button) {
			button.setAttribute('aria-pressed', button.getAttribute('data-speed-axis') === chartMode ? 'true' : 'false');
		});
		var peak = document.getElementById('track-max-speed-value');
		if (peak) peak.textContent = formatKn(track.peakSpeed);
		var zoomSelection = document.getElementById('track-speed-zoom-selection');
		if (zoomSelection) zoomSelection.disabled = true;
		var averageEl = document.getElementById('track-speed-average');
		if (averageEl) averageEl.textContent = 'Keskiarvo ' + formatKn(averageSpeed) + ' (matkan yhteenveto)';
		drawDistribution();
		if (window.navionics && window.navionics.setTrackSpeedData) {
			window.navionics.setTrackSpeedData(track.points, track.segments, track.routeConnections);
		}
		scheduleChart();
	}

	document.addEventListener('DOMContentLoaded', function() {
		var panel = document.getElementById('track-speed-panel');
		var toggle = document.getElementById('track-speed-panel-toggle');
		if (toggle && panel) {
			toggle.addEventListener('click', function() {
				var expanded = toggle.getAttribute('aria-expanded') === 'true';
				toggle.setAttribute('aria-expanded', expanded ? 'false' : 'true');
				panel.classList.toggle('is-open', !expanded);
				document.body.classList.toggle('track-speed-panel-open', !expanded);
				if (!expanded) drawChart();
			});
		}
		document.querySelectorAll('[data-speed-axis]').forEach(function(button) {
			button.addEventListener('click', function() {
				chartMode = button.getAttribute('data-speed-axis');
				updateAxisRange();
				document.querySelectorAll('[data-speed-axis]').forEach(function(item) {
					item.setAttribute('aria-pressed', item === button ? 'true' : 'false');
				});
				scheduleChart();
			});
		});
		var normalButton = document.getElementById('track-route-normal');
		var speedButton = document.getElementById('track-route-speed');
		var legend = document.getElementById('track-speed-legend');
		function setSpeedMode(enabled) {
			enabled = Boolean(enabled) && speedDataAvailable;
			if (window.navionics && window.navionics.setTrackSpeedMode) window.navionics.setTrackSpeedMode(enabled);
			if (normalButton) normalButton.setAttribute('aria-pressed', enabled ? 'false' : 'true');
			if (speedButton) speedButton.setAttribute('aria-pressed', enabled ? 'true' : 'false');
			if (legend) legend.hidden = !enabled;
		}
		applySpeedMode = setSpeedMode;
		if (normalButton) normalButton.addEventListener('click', function() { preferSpeedMode = false; setSpeedMode(false); });
		if (speedButton) speedButton.addEventListener('click', function() { preferSpeedMode = true; setSpeedMode(true); });

		var distributionToggle = document.querySelector('.speed-distribution-toggle');
		if (distributionToggle) {
			distributionToggle.addEventListener('click', function() {
				var expanded = distributionToggle.getAttribute('aria-expanded') === 'true';
				distributionToggle.setAttribute('aria-expanded', expanded ? 'false' : 'true');
				var content = document.getElementById('track-speed-distribution');
				var note = document.querySelector('.speed-distribution-note');
				if (content) content.hidden = expanded;
				if (note) note.hidden = expanded;
			});
		}

		var zoomSelection = document.getElementById('track-speed-zoom-selection');
		var zoomReset = document.getElementById('track-speed-zoom-reset');
		if (zoomSelection) zoomSelection.addEventListener('click', function() {
			if (rangeStartIndex === null || rangeEndIndex === null || !window.navionics || !window.navionics.fitTrackRange) return;
			window.navionics.fitTrackRange(rangeStartIndex, rangeEndIndex);
		});
		if (zoomReset) zoomReset.addEventListener('click', function() {
			rangeStartIndex = null;
			rangeEndIndex = null;
			if (zoomSelection) zoomSelection.disabled = true;
			if (window.navionics && window.navionics.fitTrackToAll) window.navionics.fitTrackToAll();
			scheduleChart();
		});
		var clearSelection = document.getElementById('track-speed-clear-selection');
		if (clearSelection) clearSelection.addEventListener('click', function() {
			selectedPointIndex = -1;
			var detail = document.getElementById('track-speed-selection');
			if (detail) detail.textContent = '';
			if (window.navionics && window.navionics.highlightTrackPoint) window.navionics.highlightTrackPoint(null);
			scheduleChart();
		});

		var canvas = document.getElementById('track-speed-chart');
		if (canvas) {
			canvas.addEventListener('pointerdown', function(event) {
				if (!track || !track.points.length) return;
				activePointerId = event.pointerId;
				canvas.setPointerCapture(event.pointerId);
				var rect = canvas.getBoundingClientRect();
				var ratio = Math.max(0, Math.min(1, ((event.clientX - rect.left) - 38) / Math.max(1, rect.width - 50)));
				var point = nearestPointAtX(axisRange.min + ratio * (axisRange.max - axisRange.min));
				rangeStartIndex = point.index;
				rangeEndIndex = point.index;
				selectPoint(point.index, 'chart');
			});
			canvas.addEventListener('pointermove', function(event) {
				if (!track || !track.points.length) return;
				var rect = canvas.getBoundingClientRect();
				var x = event.clientX - rect.left;
				var ratio = Math.max(0, Math.min(1, (x - 38) / Math.max(1, rect.width - 50)));
				var nearest = nearestPointAtX(axisRange.min + ratio * (axisRange.max - axisRange.min));
				if (activePointerId !== null) {
					rangeEndIndex = nearest.index;
					var zoomButton = document.getElementById('track-speed-zoom-selection');
					if (zoomButton) zoomButton.disabled = rangeStartIndex === rangeEndIndex;
					scheduleChart();
				}
				selectPoint(nearest.index, 'chart');
			});
			canvas.addEventListener('pointerup', function(event) {
				if (activePointerId !== event.pointerId) return;
				activePointerId = null;
			});
			canvas.addEventListener('pointerleave', function() {
				if (activePointerId === null && window.navionics && window.navionics.highlightTrackPoint) window.navionics.highlightTrackPoint(null);
			});
		}
		window.addEventListener('resize', scheduleChart);
	});

	window.TrackSpeed = {
		accept: accept,
		setAvailability: function(available) {
			speedDataAvailable = Boolean(available);
			var speedButton = document.getElementById('track-route-speed');
			if (speedButton) {
				speedButton.disabled = !speedDataAvailable;
				speedButton.setAttribute('aria-disabled', speedDataAvailable ? 'false' : 'true');
			}
			if (speedDataAvailable && applySpeedMode) applySpeedMode(preferSpeedMode);
			if (!speedDataAvailable) {
				if (window.navionics && window.navionics.setTrackSpeedMode) window.navionics.setTrackSpeedMode(false);
				var normalButton = document.getElementById('track-route-normal');
				var legend = document.getElementById('track-speed-legend');
				if (normalButton) normalButton.setAttribute('aria-pressed', 'true');
				if (speedButton) speedButton.setAttribute('aria-pressed', 'false');
				if (legend) legend.hidden = true;
			}
		},
		decodeKmlTrackData: decodeKmlTrackData,
		selectPoint: selectPoint,
		redraw: scheduleChart,
		setAxis: function(mode) { chartMode = mode === 'distance' ? 'distance' : 'time'; updateAxisRange(); chartPathCache = null; scheduleChart(); },
		getTrack: function() { return track; },
		setAverage: function(value) {
			averageSpeed = validNumber(value);
			var averageEl = document.getElementById('track-speed-average');
			if (averageEl) averageEl.textContent = 'Keskiarvo ' + formatKn(averageSpeed) + ' (matkan yhteenveto)';
			scheduleChart();
		},
		getSpeedClass: speedClass
	};
	window.onTrackKmlLoaded = accept;
	window.onTrackPointSelected = selectPoint;
})(window, document);
