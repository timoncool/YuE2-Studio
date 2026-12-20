/*
 * Save to library: puts the audio as edited here back into the studio's
 * library as a new song, next to the one it was opened from. Nothing is
 * overwritten: the original (a song or a separated stem) stays as it was.
 *
 * The edit is written as 24-bit PCM WAV at the editor's own sample rate and
 * sent to the studio's import, which keeps it losslessly.
 */
(function () {
	'use strict';

	var TEXT = {
		en: { save: 'Save to library', saving: 'Saving…', saved: 'Saved to the library as “%s”', failed: 'Saving failed: %s', empty: 'There is no audio to save.', edited: 'edited' },
		sl: { save: 'Shrani v knjižnico', saving: 'Shranjujem …', saved: 'Shranjeno v knjižnico kot »%s«', failed: 'Shranjevanje ni uspelo: %s', empty: 'Ni zvoka za shranjevanje.', edited: 'urejeno' },
		de: { save: 'In Bibliothek speichern', saving: 'Speichern …', saved: 'In der Bibliothek gespeichert als „%s“', failed: 'Speichern fehlgeschlagen: %s', empty: 'Es gibt keinen Ton zum Speichern.', edited: 'bearbeitet' },
		ru: { save: 'Сохранить в библиотеку', saving: 'Сохранение…', saved: 'Сохранено в библиотеку как «%s»', failed: 'Не удалось сохранить: %s', empty: 'Нет звука для сохранения.', edited: 'изменено' },
		pt: { save: 'Salvar na biblioteca', saving: 'Salvando…', saved: 'Salvo na biblioteca como “%s”', failed: 'Falha ao salvar: %s', empty: 'Não há áudio para salvar.', edited: 'editado' },
		hu: { save: 'Mentés a könyvtárba', saving: 'Mentés…', saved: 'Mentve a könyvtárba: „%s”', failed: 'A mentés nem sikerült: %s', empty: 'Nincs menthető hang.', edited: 'szerkesztett' },
		zh: { save: '保存到音乐库', saving: '正在保存…', saved: '已保存到音乐库：“%s”', failed: '保存失败：%s', empty: '没有可保存的音频。', edited: '已编辑' },
		ja: { save: 'ライブラリに保存', saving: '保存中…', saved: '「%s」としてライブラリに保存しました', failed: '保存に失敗しました: %s', empty: '保存する音声がありません。', edited: '編集済み' },
		ko: { save: '라이브러리에 저장', saving: '저장 중…', saved: '“%s”(으)로 라이브러리에 저장했습니다', failed: '저장 실패: %s', empty: '저장할 오디오가 없습니다.', edited: '편집됨' }
	};

	var params = new URLSearchParams(window.location.search);
	var language = [params.get('studio_lang'), params.get('lang')].find(function (key) {
		return Object.prototype.hasOwnProperty.call(TEXT, key);
	});
	var text = TEXT[language || 'en'];
	var audioUrl = params.get('audioUrl') || '';
	var library = window.location.origin + '/v1/library/';
	var editor = window.PKAudioEditor;
	var loaded = false;
	var appending = false;

	// Drafts can replace a ready buffer without file events. WaveSurfer resets _add during LoadDB.
	var loadDB = editor.engine.LoadDB;
	if (typeof loadDB === 'function') {
		editor.engine.LoadDB = function () {
			var append = editor.engine.wavesurfer.backend._add;
			var result = loadDB.apply(this, arguments);
			if (!append) audioUrl = '';
			return result;
		};
	}

	function discardUnloadedSource() {
		if (!loaded) audioUrl = '';
	}
	editor.listenFor('ShowError', discardUnloadedSource);
	editor.listenFor('RequestCancelModal', discardUnloadedSource);
	editor.listenFor('WillDownloadFile', function () {
		// Every load starts here, even a URL after a cancelled append.
		appending = false;
	});
	editor.listenFor('DidUnloadFile', function () {
		appending = !!editor.engine.wavesurfer.backend._add;
		// Until the replacement succeeds, cancellation can restore the loaded buffer.
		if (!loaded && !appending) audioUrl = '';
	});
	editor.listenFor('DidLoadFile', function () {
		// URL and sample loads can complete without DidUnloadFile.
		if (loaded && !appending) audioUrl = '';
		loaded = true;
		appending = false;
	});

	/** The song the editor was opened on, and the stem when it is one. */
	function sourceSong() {
		try {
			var url = new URL(audioUrl, window.location.href);
			if (url.origin !== window.location.origin) return null;
			var stem = /^\/v1\/library\/songs\/([^/]+)\/stems\/([^/]+)$/.exec(url.pathname);
			if (stem) return { id: decodeURIComponent(stem[1]), stem: decodeURIComponent(stem[2]) };
			var media = /^\/v1\/library\/media\/([^/]+)$/.exec(url.pathname);
			return media ? { id: decodeURIComponent(media[1]) } : null;
		} catch (error) {
			if (error instanceof TypeError || error instanceof URIError) return null;
			throw error;
		}
	}

	async function songTitle(response, expectedStatus) {
		if (response.status !== expectedStatus) {
			throw new Error((await response.text()) || ('HTTP ' + response.status));
		}
		var song = await response.json();
		if (!song || typeof song.title !== 'string' || !song.title.trim()) {
			throw new Error('Invalid song title');
		}
		return song.title;
	}

	async function titleFor(source) {
		var title = audioUrl.split(/[?#]/)[0].split('/').pop() || 'Audio';
		if (source) {
			var response = await fetch(library + 'songs/' + encodeURIComponent(source.id), {
				cache: 'no-store', redirect: 'error'
			});
			title = await songTitle(response, 200);
			if (source.stem) title += ' · ' + source.stem;
		}
		return title + ' · ' + text.edited;
	}

	/** 24-bit little-endian PCM WAV of every channel of the buffer. */
	function encodeWav(buffer, filename) {
		var channels = buffer.numberOfChannels;
		var frames = buffer.length;
		var bytesPerSample = 3;
		var blockAlign = channels * bytesPerSample;
		var dataBytes = frames * blockAlign;
		var out = new ArrayBuffer(44 + dataBytes + (dataBytes % 2));
		var view = new DataView(out);
		var writeTag = function (offset, tag) { for (var i = 0; i < 4; i++) view.setUint8(offset + i, tag.charCodeAt(i)); };
		writeTag(0, 'RIFF');
		view.setUint32(4, out.byteLength - 8, true);
		writeTag(8, 'WAVE');
		writeTag(12, 'fmt ');
		view.setUint32(16, 16, true);
		view.setUint16(20, 1, true);
		view.setUint16(22, channels, true);
		view.setUint32(24, buffer.sampleRate, true);
		view.setUint32(28, buffer.sampleRate * blockAlign, true);
		view.setUint16(32, blockAlign, true);
		view.setUint16(34, 24, true);
		writeTag(36, 'data');
		view.setUint32(40, dataBytes, true);
		var data = [];
		for (var c = 0; c < channels; c++) data.push(buffer.getChannelData(c));
		var bytes = new Uint8Array(out);
		var offset = 44;
		for (var f = 0; f < frames; f++) {
			for (var ch = 0; ch < channels; ch++) {
				var sample = data[ch][f];
				if (!(sample === sample)) sample = 0; // NaN
				if (sample > 1) sample = 1; else if (sample < -1) sample = -1;
				var value = Math.round(sample < 0 ? sample * 8388608 : sample * 8388607);
				bytes[offset] = value & 0xff;
				bytes[offset + 1] = (value >> 8) & 0xff;
				bytes[offset + 2] = (value >> 16) & 0xff;
				offset += 3;
			}
		}
		return new File([out], filename, { type: 'audio/wav' });
	}

	function safeFilename(title) {
		return (title.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').trim().slice(0, 120) || 'audio') + '.wav';
	}

	var button = document.createElement('button');
	var status = document.createElement('div');

	function show(message, isError) {
		status.textContent = message;
		status.style.display = message ? 'block' : 'none';
		status.style.background = isError ? '#7f1d1d' : '#14532d';
	}

	async function save(event) {
		if (button.disabled || event.detail > 1) return;
		var engine = editor.engine;
		var buffer = engine && engine.is_ready && engine.wavesurfer && engine.wavesurfer.backend && engine.wavesurfer.backend.buffer;
		if (!buffer || !buffer.length || !buffer.numberOfChannels) { show(text.empty, true); return; }
		button.disabled = true;
		button.textContent = text.saving;
		show('', false);
		try {
			var title = await titleFor(sourceSong());
			var form = new FormData();
			form.append('title', title);
			form.append('audio', encodeWav(buffer, safeFilename(title)));
			var response = await fetch(library + 'import', { method: 'POST', body: form, redirect: 'error' });
			var savedTitle = await songTitle(response, 201);
			show(text.saved.replace('%s', function () { return savedTitle; }), false);
		} catch (error) {
			show(text.failed.replace('%s', function () { return error.message || String(error); }), true);
		} finally {
			button.disabled = false;
			button.textContent = text.save;
		}
	}

	function keepNativeSpace(event) {
		if (event.key === ' ' || event.code === 'Space' || event.keyCode === 32) {
			event.stopPropagation();
		}
	}

	function mount() {
		button.type = 'button';
		button.textContent = text.save;
		button.title = text.save;
		button.setAttribute('data-studio-save', '');
		button.style.cssText = 'box-sizing:border-box;min-width:0;max-width:38%;height:26px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;padding:0 8px;border:0;border-radius:8px;' +
			'background:linear-gradient(90deg,#f97316,#db2777);color:#fff;font:600 13px system-ui,sans-serif;cursor:pointer;box-shadow:0 2px 10px rgba(0,0,0,.4)';
		button.addEventListener('click', save);
		button.addEventListener('keydown', keepNativeSpace);
		button.addEventListener('keypress', keepNativeSpace);
		status.setAttribute('role', 'status');
		status.style.cssText = 'display:none;position:fixed;right:14px;bottom:76px;z-index:9999;max-width:420px;padding:8px 12px;border-radius:8px;' +
			'color:#fff;font:13px system-ui,sans-serif;box-shadow:0 2px 10px rgba(0,0,0,.4)';
		status.addEventListener('click', function () { show('', false); });
		document.body.appendChild(status);
		// Keep the pan strip at its original width; only the meters share this row.
		var meters = document.querySelector('.pk_ftr .pk_volpar').parentElement;
		var row = document.createElement('div');
		row.style.cssText = 'display:flex;clear:both;align-items:center;gap:12px;';
		meters.style.flex = '1';
		meters.style.minWidth = '0';
		meters.before(row);
		row.append(meters, button);
	}

	if (document.body) mount();
	else document.addEventListener('DOMContentLoaded', mount);
})();
