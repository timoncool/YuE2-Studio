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
	var language = params.get('studio_lang') || params.get('lang') || 'en';
	var text = TEXT[language] || TEXT.en;
	var audioUrl = params.get('audioUrl') || '';

	/** The song the editor was opened on, and the stem when it is one. */
	function origin() {
		var url;
		try { url = new URL(audioUrl, window.location.href); } catch (e) { return null; }
		var stem = /\/v1\/library\/songs\/([^/]+)\/stems\/([^/?#]+)/.exec(url.pathname);
		if (stem) return { base: url.origin, id: decodeURIComponent(stem[1]), stem: decodeURIComponent(stem[2]) };
		var media = /\/v1\/library\/media\/([^/?#]+)/.exec(url.pathname);
		if (media) return { base: url.origin, id: decodeURIComponent(media[1]), stem: null };
		return { base: url.origin, id: null, stem: null };
	}

	function titleFor(source) {
		var fallback = (audioUrl.split('/').pop() || 'Audio').split('?')[0];
		if (!source || !source.id) return Promise.resolve(fallback + ' · ' + text.edited);
		return fetch(source.base + '/v1/library/songs/' + encodeURIComponent(source.id), { cache: 'no-store' })
			.then(function (response) { return response.ok ? response.json() : null; })
			.catch(function () { return null; })
			.then(function (song) {
				var title = song && song.title ? song.title : fallback;
				if (source.stem) title += ' · ' + source.stem;
				return title + ' · ' + text.edited;
			});
	}

	/** 24-bit little-endian PCM WAV of every channel of the buffer. */
	function encodeWav(buffer) {
		var channels = buffer.numberOfChannels;
		var frames = buffer.length;
		var bytesPerSample = 3;
		var blockAlign = channels * bytesPerSample;
		var dataBytes = frames * blockAlign;
		var out = new ArrayBuffer(44 + dataBytes);
		var view = new DataView(out);
		var writeTag = function (offset, tag) { for (var i = 0; i < 4; i++) view.setUint8(offset + i, tag.charCodeAt(i)); };
		writeTag(0, 'RIFF');
		view.setUint32(4, 36 + dataBytes, true);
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
		return new Blob([out], { type: 'audio/wav' });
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

	function save() {
		var engine = window.PKAudioEditor && window.PKAudioEditor.engine;
		var buffer = engine && engine.wavesurfer && engine.wavesurfer.backend && engine.wavesurfer.backend.buffer;
		if (!buffer || !buffer.length) { show(text.empty, true); return; }
		var source = origin();
		button.disabled = true;
		button.textContent = text.saving;
		show('', false);
		titleFor(source).then(function (title) {
			var form = new FormData();
			form.append('title', title);
			form.append('audio', encodeWav(buffer), safeFilename(title));
			var base = source ? source.base : window.location.origin;
			return fetch(base + '/v1/library/import', { method: 'POST', body: form }).then(function (response) {
				if (!response.ok) {
					return response.text().then(function (body) {
						var message = body;
						try { message = JSON.parse(body).error || body; } catch (e) { /* plain text */ }
						throw new Error(message || ('HTTP ' + response.status));
					});
				}
				return response.json();
			}).then(function (song) {
				show(text.saved.replace('%s', (song && (song.title || (song.song && song.song.title))) || title), false);
			});
		}).catch(function (error) {
			show(text.failed.replace('%s', error && error.message ? error.message : String(error)), true);
		}).then(function () {
			button.disabled = false;
			button.textContent = text.save;
		});
	}

	function mount() {
		button.type = 'button';
		button.textContent = text.save;
		button.title = text.save;
		button.setAttribute('data-studio-save', '');
		button.style.cssText = 'position:fixed;right:14px;bottom:14px;z-index:9999;padding:8px 14px;border:0;border-radius:8px;' +
			'background:linear-gradient(90deg,#f97316,#db2777);color:#fff;font:600 13px system-ui,sans-serif;cursor:pointer;box-shadow:0 2px 10px rgba(0,0,0,.4)';
		button.addEventListener('click', save);
		status.setAttribute('role', 'status');
		status.style.cssText = 'display:none;position:fixed;right:14px;bottom:56px;z-index:9999;max-width:420px;padding:8px 12px;border-radius:8px;' +
			'color:#fff;font:13px system-ui,sans-serif;box-shadow:0 2px 10px rgba(0,0,0,.4)';
		status.addEventListener('click', function () { show('', false); });
		document.body.appendChild(status);
		document.body.appendChild(button);
	}

	if (document.body) mount();
	else document.addEventListener('DOMContentLoaded', mount);
})();
