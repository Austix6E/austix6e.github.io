(function () {
    "use strict";

    var $ = function (id) { return document.getElementById(id); };
    var canvas = $("waveform");
    var context = canvas.getContext("2d");
    var isSweep = false;
    var waveformView = "cycles";
    var audio = null;
    var mp3EncoderPromise = null;
    var sampleChunkSize = 32768;
    var longFileSampleThreshold = 1000000;
    var progressHideTimer = null;

    function settings() {
        var rate = Number($("sampleRate").value);
        var result;
        if (isSweep) {
            result = {
                sweep: true,
                startFrequency: Number($("startFrequency").value),
                stopFrequency: Number($("stopFrequency").value),
                startAmplitude: Number($("startAmplitude").value),
                stopAmplitude: Number($("stopAmplitude").value),
                duration: Number($("duration").value),
                sweepDuration: Number($("sweepDuration").value),
                reverseFrequency: $("reverseFrequency").checked,
                reverseAmplitude: $("reverseAmplitude").checked,
                bitDepth: Number($("wavBitDepth").value),
                sampleRate: rate
            };
        } else {
            result = {
                sweep: false,
                startFrequency: Number($("frequency").value),
                stopFrequency: Number($("frequency").value),
                startAmplitude: Number($("amplitude").value),
                stopAmplitude: Number($("amplitude").value),
                duration: Number($("duration").value),
                bitDepth: Number($("wavBitDepth").value),
                sampleRate: rate
            };
        }
        return result;
    }

    function validate(value) {
        var fields = [
            ["duration", value.duration, 0.1, Number.MAX_VALUE],
            ["startFrequency", value.startFrequency, 1, value.sampleRate / 2],
            ["stopFrequency", value.stopFrequency, 1, value.sampleRate / 2],
            ["startAmplitude", value.startAmplitude, -96, 0],
            ["stopAmplitude", value.stopAmplitude, -96, 0]
        ];
        if (value.sweep) fields.push(["sweepDuration", value.sweepDuration, 0.1, 120]);
        for (var i = 0; i < fields.length; i += 1) {
            if (!Number.isFinite(fields[i][1]) || fields[i][1] < fields[i][2] || fields[i][1] > fields[i][3]) {
                return fields[i][0] === "duration"
                    ? "File duration must be at least 0.1 seconds."
                    : fields[i][0] === "sweepDuration"
                        ? "Sweep duration must be between 0.1 and 120 seconds."
                    : fields[i][0].indexOf("Frequency") !== -1
                        ? "Frequencies must be between 1 Hz and half the selected sample rate."
                        : "Amplitude must be between −96 and 0 dBFS.";
            }
        }
        if (!Number.isFinite(value.duration * value.sampleRate) ||
            value.duration * value.sampleRate > Number.MAX_SAFE_INTEGER) {
            return "File duration is too large to represent safely.";
        }
        if (value.bitDepth !== 16 && value.bitDepth !== 24) {
            return "Choose a supported WAV PCM bit depth.";
        }
        return "";
    }

    function updateDurationWarning(value) {
        var sampleCount = value.duration * value.sampleRate;
        var warning = $("durationWarning");
        warning.hidden = !Number.isFinite(sampleCount) || sampleCount < longFileSampleThreshold;
        if (!warning.hidden) {
            var pcmMegabytes = sampleCount * value.bitDepth / 8 / (1024 * 1024);
            warning.textContent = "Long file: approximately " + pcmMegabytes.toFixed(1) +
                " MB of PCM audio. Generation may take a while and use more memory.";
        }
        $("wavExportTitle").textContent = "WAV · " + value.bitDepth + "-bit signed PCM";
    }

    function amplitudeAt(value, progress) {
        var levelProgress = progress;
        if (value.sweep) {
            var elapsed = progress * value.duration;
            var sweepIndex = Math.floor(elapsed / value.sweepDuration);
            levelProgress = (elapsed % value.sweepDuration) / value.sweepDuration;
            if (value.reverseAmplitude && sweepIndex % 2 === 0) levelProgress = 1 - levelProgress;
        }
        return Math.pow(10, (value.startAmplitude + (value.stopAmplitude - value.startAmplitude) * levelProgress) / 20);
    }

    function phaseAt(value, time) {
        if (!value.sweep) return 2 * Math.PI * value.startFrequency * time;
        var sweepTime = time % value.sweepDuration;
        var completedSweeps = Math.floor(time / value.sweepDuration);
        var reverse = value.reverseFrequency && completedSweeps % 2 === 0;
        var sweepStartFrequency = reverse ? value.stopFrequency : value.startFrequency;
        var sweepStopFrequency = reverse ? value.startFrequency : value.stopFrequency;
        var slope = (sweepStopFrequency - sweepStartFrequency) / value.sweepDuration;
        var phasePerSweep = Math.PI * (value.startFrequency + value.stopFrequency) * value.sweepDuration;
        var phaseInSweep = 2 * Math.PI * (
            sweepStartFrequency * sweepTime + slope * sweepTime * sweepTime / 2
        );
        return completedSweeps * phasePerSweep + phaseInSweep;
    }

    function formatAxisTime(seconds) {
        return seconds < 1
            ? (seconds * 1000).toFixed(seconds < 0.01 ? 2 : 1) + " ms"
            : seconds.toFixed(1) + " sec";
    }

    function drawWaveform() {
        var value = settings();
        var error = validate(value);
        updateDurationWarning(value);
        $("fullSignalWarning").hidden = waveformView !== "full";
        var bounds = canvas.getBoundingClientRect();
        if (!bounds.width || !bounds.height) return;
        var scale = window.devicePixelRatio || 1;
        canvas.width = Math.round(bounds.width * scale);
        canvas.height = Math.round(bounds.height * scale);
        context.setTransform(scale, 0, 0, scale, 0, 0);
        var width = bounds.width;
        var height = bounds.height;
        context.clearRect(0, 0, width, height);
        context.fillStyle = "#0c1216";
        context.fillRect(0, 0, width, height);

        for (var line = 0; line < 5; line += 1) {
            var y = 12 + line * (height - 24) / 4;
            context.beginPath();
            context.strokeStyle = line === 2 ? "#2a383e" : "#1b272d";
            context.lineWidth = 1;
            context.setLineDash(line === 2 ? [] : [2, 5]);
            context.moveTo(0, y);
            context.lineTo(width, y);
            context.stroke();
        }
        context.setLineDash([]);

        if (error) {
            context.fillStyle = "#718087";
            context.font = "11px monospace";
            context.textAlign = "center";
            context.fillText("Check signal settings to preview", width / 2, height / 2 + 4);
            $("message").textContent = error;
            $("message").classList.add("error");
            return;
        }
        $("message").textContent = "";
        $("message").classList.remove("error");
        var center = height / 2;
        var firstSweepFrequency = value.sweep && value.reverseFrequency
            ? value.stopFrequency
            : value.startFrequency;
        var viewDuration = waveformView === "cycles"
            ? Math.min(value.duration, 6 / firstSweepFrequency)
            : value.duration;
        var points = Math.max(300, Math.round(width * 4));
        var useEnvelope = waveformView === "full" &&
            Math.max(value.startFrequency, value.stopFrequency) * viewDuration > points / 2;

        if (useEnvelope) {
            context.beginPath();
            for (var column = 0; column <= points; column += 1) {
                var envelopeProgress = column / points;
                var envelopeTime = envelopeProgress * viewDuration;
                var envelope = height * 0.41 * amplitudeAt(value, envelopeTime / value.duration);
                var upper = center - envelope;
                if (column === 0) context.moveTo(envelopeProgress * width, upper);
                else context.lineTo(envelopeProgress * width, upper);
            }
            for (var reverse = points; reverse >= 0; reverse -= 1) {
                var reverseProgress = reverse / points;
                var reverseTime = reverseProgress * viewDuration;
                var reverseEnvelope = height * 0.41 * amplitudeAt(value, reverseTime / value.duration);
                context.lineTo(reverseProgress * width, center + reverseEnvelope);
            }
            context.closePath();
            context.fillStyle = "rgba(97, 230, 193, 0.28)";
            context.fill();
        } else {
            context.beginPath();
            for (var p = 0; p <= points; p += 1) {
                var progress = p / points;
                var sampleTime = progress * viewDuration;
                var level = amplitudeAt(value, sampleTime / value.duration);
                var yPoint = center - Math.sin(phaseAt(value, sampleTime)) * height * 0.41 * level;
                if (p === 0) context.moveTo(progress * width, yPoint);
                else context.lineTo(progress * width, yPoint);
            }
            context.strokeStyle = "#61e6c1";
            context.lineWidth = 1.7;
            context.shadowBlur = 11;
            context.shadowColor = "rgba(97, 230, 193, 0.34)";
            context.stroke();
            context.shadowBlur = 0;
        }
        updateSummary(value, viewDuration, useEnvelope);
    }

    function updateSummary(value, viewDuration, useEnvelope) {
        var duration = value.duration;
        var label;
        var level;
        if (value.sweep) {
            label = formatNumber(value.startFrequency) + " → " + formatNumber(value.stopFrequency) + " Hz sweep";
            level = formatDb(value.startAmplitude) + " → " + formatDb(value.stopAmplitude);
            $("waveLabel").textContent = "FREQUENCY + AMPLITUDE SWEEP";
        } else {
            label = formatNumber(value.startFrequency) + " Hz sine";
            level = formatDb(value.startAmplitude);
            $("waveLabel").textContent = "SINE WAVE";
        }
        $("waveDuration").textContent = waveformView === "cycles"
            ? (value.sweep ? "SWEEP DETAIL" : (viewDuration < duration ? "FIRST 6 CYCLES" : "FULL DURATION"))
            : (useEnvelope ? "AMPLITUDE ENVELOPE" : "FULL DURATION");
        $("axisMid").textContent = formatAxisTime(viewDuration / 2);
        $("axisEnd").textContent = formatAxisTime(viewDuration);
        $("waveDb").textContent = level + (value.sweep ? "" : " dBFS");
        $("summarySignal").textContent = label;
        $("summaryLevel").textContent = level + " dBFS";
        $("summaryLevelLabel").textContent = value.sweep ? "LEVEL RANGE" : "PEAK LEVEL";
        $("summaryLength").textContent = duration.toFixed(1) + " sec";
    }

    function formatNumber(number) {
        return Math.round(number).toLocaleString("en-US");
    }

    function formatDb(number) {
        return (number < 0 ? "−" : "") + Math.abs(number).toFixed(1);
    }

    function wavHeader(sampleRate, sampleCount, bitDepth) {
        var buffer = new ArrayBuffer(44);
        var view = new DataView(buffer);
        var bytesPerSample = bitDepth / 8;
        var dataSize = sampleCount * bytesPerSample;
        function writeString(offset, text) {
            for (var i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
        }
        writeString(0, "RIFF");
        view.setUint32(4, 36 + dataSize, true);
        writeString(8, "WAVE");
        writeString(12, "fmt ");
        view.setUint32(16, 16, true);
        view.setUint16(20, 1, true);
        view.setUint16(22, 1, true);
        view.setUint32(24, sampleRate, true);
        view.setUint32(28, sampleRate * bytesPerSample, true);
        view.setUint16(32, bytesPerSample, true);
        view.setUint16(34, bitDepth, true);
        writeString(36, "data");
        view.setUint32(40, dataSize, true);
        return buffer;
    }

    function wavPcmChunk(pcm, bitDepth) {
        var bytesPerSample = bitDepth / 8;
        var buffer = new ArrayBuffer(pcm.length * bytesPerSample);
        var view = new DataView(buffer);
        for (var i = 0; i < pcm.length; i += 1) {
            if (bitDepth === 16) {
                view.setInt16(i * bytesPerSample, pcm[i], true);
            } else {
                var sample = pcm[i];
                var offset = i * bytesPerSample;
                view.setUint8(offset, sample & 0xff);
                view.setUint8(offset + 1, (sample >> 8) & 0xff);
                view.setUint8(offset + 2, (sample >> 16) & 0xff);
            }
        }
        return buffer;
    }

    function createAudioBlob(value, format, onProgress) {
        var outputRate = format === "mp3" ? Math.min(value.sampleRate, 48000) : value.sampleRate;
        var maxFrequency = Math.max(value.startFrequency, value.stopFrequency);
        if (format === "mp3" && maxFrequency > outputRate / 2) {
            return Promise.reject(new Error("MP3 at this sample rate cannot represent frequencies above 24 kHz. Choose a lower frequency or export WAV."));
        }
        var sampleCount = Math.floor(outputRate * value.duration);
        if (!Number.isSafeInteger(sampleCount) || sampleCount < 1) {
            return Promise.reject(new Error("This file is too large to generate in the browser."));
        }
        var bytesPerSample = value.bitDepth / 8;
        var maxWavSampleCount = Math.floor((0xffffffff - 36) / bytesPerSample);
        if (format === "wav" && sampleCount > maxWavSampleCount) {
            return Promise.reject(new Error("WAV files cannot exceed 4 GB. Shorten the file or choose MP3."));
        }

        var encoderPromise = format === "mp3" ? loadMp3Encoder() : Promise.resolve(null);
        return encoderPromise.then(function (encoderLib) {
            return new Promise(function (resolve, reject) {
                var chunks = format === "wav" ? [wavHeader(outputRate, sampleCount, value.bitDepth)] : [];
                var encoder = format === "mp3" ? new encoderLib.Mp3Encoder(1, outputRate, 192) : null;
                var offset = 0;

                function generateChunk() {
                    try {
                        var end = Math.min(offset + sampleChunkSize, sampleCount);
                        var bitDepth = format === "wav" ? value.bitDepth : 16;
                        var pcm = bitDepth === 24 ? new Int32Array(end - offset) : new Int16Array(end - offset);
                        var maximumSample = bitDepth === 24 ? 8388607 : 32767;
                        var minimumSample = bitDepth === 24 ? -8388608 : -32768;
                        for (var i = offset; i < end; i += 1) {
                            var progress = i / sampleCount;
                            var sample = Math.sin(phaseAt(value, i / outputRate)) * amplitudeAt(value, progress);
                            var scale = sample < 0 ? maximumSample + 1 : maximumSample;
                            pcm[i - offset] = Math.max(minimumSample, Math.min(maximumSample, Math.round(sample * scale)));
                        }
                        if (format === "wav") {
                            chunks.push(wavPcmChunk(pcm, bitDepth));
                        } else {
                            var encoded = encoder.encodeBuffer(pcm);
                            if (encoded.length) chunks.push(new Uint8Array(encoded));
                        }
                        offset = end;
                        if (onProgress) onProgress(offset / sampleCount * 0.98);
                        if (offset < sampleCount) {
                            window.setTimeout(generateChunk, 0);
                            return;
                        }
                        if (encoder) {
                            var finalChunk = encoder.flush();
                            if (finalChunk.length) chunks.push(new Uint8Array(finalChunk));
                        }
                        var blob = new Blob(chunks, { type: format === "wav" ? "audio/wav" : "audio/mpeg" });
                        if (onProgress) onProgress(1);
                        resolve(blob);
                    } catch (error) {
                        reject(error);
                    }
                }

                generateChunk();
            });
        });
    }

    function updateSaveProgress(label, progress) {
        if (progressHideTimer !== null) {
            window.clearTimeout(progressHideTimer);
            progressHideTimer = null;
        }
        $("saveProgress").hidden = false;
        $("saveProgressText").textContent = label;
        var percentage = Math.floor(progress * 100);
        $("saveProgressBar").value = percentage;
        $("saveProgressPercent").textContent = percentage + "%";
    }

    function hideSaveProgress() {
        if (progressHideTimer !== null) {
            window.clearTimeout(progressHideTimer);
            progressHideTimer = null;
        }
        $("saveProgress").hidden = true;
    }

    function completeSaveProgress() {
        updateSaveProgress("Export complete", 1);
        progressHideTimer = window.setTimeout(hideSaveProgress, 1800);
    }

    function download(blob, extension) {
        var link = document.createElement("a");
        var url = URL.createObjectURL(blob);
        link.href = url;
        link.download = "test-tone." + extension;
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    }

    function loadMp3Encoder() {
        if (window.lamejs) return Promise.resolve(window.lamejs);
        if (mp3EncoderPromise) return mp3EncoderPromise;
        mp3EncoderPromise = new Promise(function (resolve, reject) {
            var script = document.createElement("script");
            script.src = "https://cdnjs.cloudflare.com/ajax/libs/lamejs/1.2.1/lame.min.js";
            script.onload = function () {
                if (window.lamejs && window.lamejs.Mp3Encoder) resolve(window.lamejs);
                else reject(new Error("MP3 encoder could not be initialized."));
            };
            script.onerror = function () {
                mp3EncoderPromise = null;
                reject(new Error("Could not load the MP3 encoder. Check your internet connection and try again."));
            };
            document.head.appendChild(script);
        });
        return mp3EncoderPromise;
    }

    function exportAudio(format) {
        var value = settings();
        var error = validate(value);
        if (error) {
            $("message").textContent = error;
            $("message").classList.add("error");
            return;
        }
        $("wavButton").disabled = true;
        $("mp3Button").disabled = true;
        $("playButton").disabled = true;
        $("message").textContent = format === "wav" ? "Preparing WAV…" : "Loading MP3 encoder…";
        $("message").classList.remove("error");
        updateSaveProgress(format === "wav" ? "Generating WAV…" : "Loading MP3 encoder…", 0);
        createAudioBlob(value, format, function (progress) {
            updateSaveProgress(format === "wav" ? "Generating WAV…" : "Encoding MP3…", progress);
        }).then(function (blob) {
            download(blob, format);
            $("message").textContent = format.toUpperCase() + " exported successfully.";
            completeSaveProgress();
        }).catch(function (error) {
            hideSaveProgress();
            $("message").textContent = error.message || "Export failed. Please try again.";
            $("message").classList.add("error");
        }).then(function () {
            $("wavButton").disabled = false;
            $("mp3Button").disabled = false;
            $("playButton").disabled = false;
        });
    }

    function playPreview() {
        var value = settings();
        var error = validate(value);
        if (error) {
            $("message").textContent = error;
            $("message").classList.add("error");
            return;
        }
        if (audio) {
            audio.pause();
            URL.revokeObjectURL(audio.src);
        }
        $("playButton").disabled = true;
        $("wavButton").disabled = true;
        $("mp3Button").disabled = true;
        updateSaveProgress("Generating preview…", 0);
        createAudioBlob(value, "wav", function (progress) {
            updateSaveProgress("Generating preview…", progress);
        }).then(function (blob) {
            hideSaveProgress();
            audio = new Audio(URL.createObjectURL(blob));
            audio.onended = function () {
                $("playButton").disabled = false;
                $("stopButton").disabled = true;
                URL.revokeObjectURL(audio.src);
            };
            $("wavButton").disabled = false;
            $("mp3Button").disabled = false;
            return audio.play();
        }).then(function () {
            $("stopButton").disabled = false;
            $("message").textContent = "Playing preview…";
            $("message").classList.remove("error");
        }).catch(function (error) {
            hideSaveProgress();
            $("playButton").disabled = false;
            $("wavButton").disabled = false;
            $("mp3Button").disabled = false;
            $("message").textContent = error.message || "Playback could not start. Check your browser audio settings.";
            $("message").classList.add("error");
        });
    }

    function stopPreview() {
        if (!audio) return;
        audio.pause();
        audio.currentTime = 0;
        URL.revokeObjectURL(audio.src);
        audio = null;
        $("playButton").disabled = false;
        $("stopButton").disabled = true;
        $("message").textContent = "";
    }

    $("toneMode").addEventListener("click", function () {
        isSweep = false;
        $("toneMode").classList.add("active");
        $("toneMode").setAttribute("aria-pressed", "true");
        $("sweepMode").classList.remove("active");
        $("sweepMode").setAttribute("aria-pressed", "false");
        $("toneFields").hidden = false;
        $("sweepFields").hidden = true;
        drawWaveform();
    });
    $("sweepMode").addEventListener("click", function () {
        isSweep = true;
        $("sweepMode").classList.add("active");
        $("sweepMode").setAttribute("aria-pressed", "true");
        $("toneMode").classList.remove("active");
        $("toneMode").setAttribute("aria-pressed", "false");
        $("toneFields").hidden = true;
        $("sweepFields").hidden = false;
        drawWaveform();
    });
    $("cyclesView").addEventListener("click", function () {
        waveformView = "cycles";
        $("cyclesView").classList.add("active");
        $("cyclesView").setAttribute("aria-pressed", "true");
        $("fullView").classList.remove("active");
        $("fullView").setAttribute("aria-pressed", "false");
        drawWaveform();
    });
    $("fullView").addEventListener("click", function () {
        waveformView = "full";
        $("fullView").classList.add("active");
        $("fullView").setAttribute("aria-pressed", "true");
        $("cyclesView").classList.remove("active");
        $("cyclesView").setAttribute("aria-pressed", "false");
        drawWaveform();
    });
    document.querySelectorAll("input, select").forEach(function (input) {
        input.addEventListener("input", drawWaveform);
        input.addEventListener("change", drawWaveform);
    });
    $("playButton").addEventListener("click", playPreview);
    $("stopButton").addEventListener("click", stopPreview);
    $("wavButton").addEventListener("click", function () { exportAudio("wav"); });
    $("mp3Button").addEventListener("click", function () { exportAudio("mp3"); });
    window.addEventListener("resize", drawWaveform);
    drawWaveform();
}());
