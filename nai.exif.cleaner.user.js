// ==UserScript==
// @name       NovelAI EXIF 제거기 및 업스케일러 (다운로드 버튼 항상 맨아래 배치)
// @namespace    http://tampermonkey.net/
// @version      17.3
// @description  NovelAI 이미지 EXIF 제거, 2배 업스케일링, 단일 이미지 편집, 자동 생성 다운로드 및 파일 이름 커스텀 설정(랜덤/순번/접두사 위치변경/무작위/직접입력) 통합
// @author       You
// @match        https://novelai.net/image*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function() {
    'use strict';

    const STORAGE_KEY_POS = 'nai_dl_toolbar_pos';
    const STORAGE_KEY_FORMAT = 'nai_dl_format';
    const STORAGE_KEY_UPSCALE_ONOFF = 'nai_upscale_onoff';
    const STORAGE_KEY_EDIT_ONOFF = 'nai_edit_onoff';
    const STORAGE_KEY_AUTOGEN_ONOFF = 'nai_autogen_onoff';
    const STORAGE_KEY_WEBP_MODE = 'nai_webp_mode'; // 'keep' 또는 'reduce'

    // 파일 이름 관련 스토리지 키
    const STORAGE_KEY_FILENAME_MODE = 'nai_filename_mode'; // 'random15', 'sequence', 'prefix', 'random_chars', 'custom'
    const STORAGE_KEY_SEQ_CURRENT = 'nai_seq_current';
    const STORAGE_KEY_PREFIX_VAL = 'nai_prefix_val';
    const STORAGE_KEY_PREFIX_SEP = 'nai_prefix_sep';
    const STORAGE_KEY_PREFIX_POS = 'nai_prefix_pos'; // 'before' (접두사+순번) 또는 'after' (순번+접두사)
    const STORAGE_KEY_RANDOM_LEN = 'nai_random_len';
    const STORAGE_KEY_CUSTOM_NAME = 'nai_custom_name';

    const STORAGE_KEY_AUTO_COUNT = 'nai_dl_auto_count';
    const STORAGE_KEY_AUTO_INTERVAL = 'nai_dl_auto_interval';
    const STORAGE_KEY_TERMS_AGREED = 'nai_dl_terms_agreed';

    const DB_NAME = 'nai_dir_storage_db';
    const STORE_NAME = 'handles';
    const HANDLE_KEY = 'target_dir_handle';
    let targetDirectoryHandle = null;

    let selectedFormat = localStorage.getItem(STORAGE_KEY_FORMAT) || 'png';
    let upscaleEnabled = localStorage.getItem(STORAGE_KEY_UPSCALE_ONOFF) !== 'false';
    let editEnabled = localStorage.getItem(STORAGE_KEY_EDIT_ONOFF) !== 'false';
    let autoGenEnabled = localStorage.getItem(STORAGE_KEY_AUTOGEN_ONOFF) !== 'false';
    let webpMode = localStorage.getItem(STORAGE_KEY_WEBP_MODE) || 'keep';

    // 파일 이름 설정값 불러오기
    let filenameMode = localStorage.getItem(STORAGE_KEY_FILENAME_MODE) || 'random15';
    let seqCurrent = parseInt(localStorage.getItem(STORAGE_KEY_SEQ_CURRENT), 10);
    if (isNaN(seqCurrent)) seqCurrent = 1;

    let prefixVal = localStorage.getItem(STORAGE_KEY_PREFIX_VAL) !== null ? localStorage.getItem(STORAGE_KEY_PREFIX_VAL) : 'image';
    let prefixSep = localStorage.getItem(STORAGE_KEY_PREFIX_SEP) !== null ? localStorage.getItem(STORAGE_KEY_PREFIX_SEP) : '';
    let prefixPos = localStorage.getItem(STORAGE_KEY_PREFIX_POS) || 'before';

    let randomLen = parseInt(localStorage.getItem(STORAGE_KEY_RANDOM_LEN), 10);
    if (isNaN(randomLen) || randomLen < 1) randomLen = 10;
    if (randomLen > 50) randomLen = 50;

    let customNameVal = localStorage.getItem(STORAGE_KEY_CUSTOM_NAME) !== null ? localStorage.getItem(STORAGE_KEY_CUSTOM_NAME) : 'novelai_image';

    let isAutoGenerating = false;
    let autoGenTargetCount = 0;
    let autoGenCurrentCount = 0;
    let autoGenInterval = parseFloat(localStorage.getItem(STORAGE_KEY_AUTO_INTERVAL)) || 2;

    let formatBtnElements = {};

    // 다운로드 버튼을 항상 툴바 최하단에 유지하는 헬퍼
    function pinDownloadButtonToBottom(toolbarEl = null, dlBtnEl = null) {
        const toolbar = toolbarEl || document.getElementById('nai-dl-toolbar');
        const dlBtn = dlBtnEl || document.getElementById('nai-manual-dl-btn');
        if (!toolbar || !dlBtn) return;
        dlBtn.style.order = '9999';
        if (toolbar.lastElementChild !== dlBtn) {
            toolbar.appendChild(dlBtn);
        }
    }

    function openDB() {
        return new Promise((resolve, reject) => {
            const request = indexedDB.open(DB_NAME, 1);
            request.onupgradeneeded = (e) => {
                const db = e.target.result;
                if (!db.objectStoreNames.contains(STORE_NAME)) {
                    db.createObjectStore(STORE_NAME);
                }
            };
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
    }

    async function saveDirectoryHandle(handle) {
        try {
            const db = await openDB();
            const tx = db.transaction(STORE_NAME, 'readwrite');
            tx.objectStore(STORE_NAME).put(handle, HANDLE_KEY);
            return new Promise((resolve, reject) => {
                tx.oncomplete = () => resolve();
                tx.onerror = () => reject(tx.error);
            });
        } catch (e) {
            console.error('디렉토리 핸들 저장 실패:', e);
        }
    }

    async function loadSavedDirectoryHandle() {
        try {
            const db = await openDB();
            const tx = db.transaction(STORE_NAME, 'readonly');
            const request = tx.objectStore(STORE_NAME).get(HANDLE_KEY);
            return new Promise((resolve) => {
                request.onsuccess = () => resolve(request.result || null);
                request.onerror = () => resolve(null);
            });
        } catch (e) {
            console.error('디렉토리 핸들 불러오기 실패:', e);
            return null;
        }
    }

    async function removeDirectoryHandle() {
        try {
            const db = await openDB();
            const tx = db.transaction(STORE_NAME, 'readwrite');
            tx.objectStore(STORE_NAME).delete(HANDLE_KEY);
            return new Promise((resolve, reject) => {
                tx.oncomplete = () => resolve();
                tx.onerror = () => reject(tx.error);
            });
        } catch (e) {
            console.error('디렉토리 핸들 삭제 실패:', e);
        }
    }

    function getToastContainer() {
        let toastContainer = document.getElementById('nai-toast-container');
        if (!toastContainer) {
            toastContainer = document.createElement('div');
            toastContainer.id = 'nai-toast-container';
            toastContainer.style.cssText = `
                position: fixed; top: 24px; right: 145px; z-index: 1000000;
                display: flex; flex-direction: column; gap: 8px; pointer-events: none; font-family: sans-serif;
            `;
            document.body.appendChild(toastContainer);
        }
        return toastContainer;
    }

    function showDownloadToast(message) {
        const toastContainer = getToastContainer();
        const toast = document.createElement('div');
        toast.innerText = message;
        toast.style.cssText = `
            background: rgba(20, 20, 30, 0.92); color: #fff; padding: 10px 16px; border-radius: 8px;
            font-size: 13px; border: 1px solid rgba(255, 255, 255, 0.2); box-shadow: 0 4px 16px rgba(0, 0, 0, 0.4);
            backdrop-filter: blur(6px); opacity: 0; transform: translateY(-10px);
            transition: opacity 0.25s ease, transform 0.25s ease; pointer-events: auto; max-width: 360px; word-break: break-all;
        `;
        toastContainer.appendChild(toast);

        requestAnimationFrame(() => {
            toast.style.opacity = '1';
            toast.style.transform = 'translateY(0)';
        });

        setTimeout(() => {
            toast.style.opacity = '0';
            toast.style.transform = 'translateY(-10px)';
            setTimeout(() => { if (toast.parentNode) toast.parentNode.removeChild(toast); }, 250);
        }, 3000);
    }

    function showTermsModal() {
        return new Promise((resolve) => {
            const overlay = document.createElement('div');
            overlay.id = 'nai-terms-overlay';
            overlay.style.cssText = `
                position: fixed; top: 0; left: 0; width: 100vw; height: 100vh;
                background: rgba(0, 0, 0, 0.75); backdrop-filter: blur(5px); z-index: 10000000;
                display: flex; align-items: center; justify-content: center; font-family: sans-serif;
            `;

            const modal = document.createElement('div');
            modal.style.cssText = `
                background: #181825; color: #f3f4f6; width: 90%; max-width: 780px; border-radius: 12px;
                border: 1px solid rgba(255, 255, 255, 0.2); box-shadow: 0 10px 30px rgba(0, 0, 0, 0.6);
                padding: 20px; display: flex; flex-direction: column; gap: 16px;
            `;

            const title = document.createElement('h2');
            title.innerText = '🔄 약관 동의';
            title.style.cssText = `margin: 0; font-size: 18px; font-weight: bold; border-bottom: 1px solid rgba(255, 255, 255, 0.1); padding-bottom: 10px;`;

            const contentBox = document.createElement('div');
            contentBox.innerHTML = `
            <h3 style="margin: 0 0 6px 0;">자동 배치 생성·다운로드 이용 안내</h3>
            <p style="margin: 0 0 6px 0;">자동 배치 기능을 처음 실행하기 전에 아래 내용을 반드시 확인해 주세요.</p>
            <ul style="padding-left: 20px; margin: 0 0 6px 0;">
              <li style="margin-bottom: 3px;"><strong>생성 간격 설정:</strong> 처음 실행할 때 생성 간격을 반드시 <strong>2초 이상</strong>으로 설정해 주세요. 어떤 경우에도 <strong>1.5초 이하</strong>로 설정하여 실행하지 마세요.</li>
              <li style="margin-bottom: 3px;"><strong>약관 준수:</strong> NovelAI 이용약관은 자동화 자체를 일률적으로 금지하는 것이 아니라, 서비스에서 정한 제한을 무시하거나 서버에 과도한 부하를 주는 자동화 이용을 금지하고 있습니다.</li>
              <li><strong>계정 이용 책임:</strong> 자동화 기능을 통해 계정에서 발생하는 활동과 약관 위반으로 인한 불이익은 이용자 본인의 책임입니다.</li>
            </ul>
            <p style="margin: 0;">안전한 이용을 위해 위 사항을 준수해 주세요. 자세한 내용은 <a href="https://novelai.net/terms" target="_blank" style="color: #0066cc;">NovelAI 이용약관</a>을 참고하시기 바랍니다.</p>
            `;
            contentBox.style.cssText = `
                background: rgba(0, 0, 0, 0.3); border: 1px solid rgba(255, 255, 255, 0.1); border-radius: 6px;
                padding: 12px; font-size: 13px; line-height: 1.4; max-height: 520px; overflow-y: auto; color: #d1d5db;
            `;

            const agreementText = document.createElement('div');
            agreementText.innerText = '위 내용을 확인했으며, 자동 배치 생성·다운로드 이용에 동의합니다.';
            agreementText.style.cssText = `font-size: 12px; color: #a1a1aa; text-align: center;`;

            const btnContainer = document.createElement('div');
            btnContainer.style.cssText = `display: flex; gap: 10px; justify-content: flex-end;`;

            const cancelBtn = document.createElement('button');
            cancelBtn.innerText = '취소';
            cancelBtn.style.cssText = `flex: 1; background: #475569; color: #fff; border: none; padding: 8px 16px; border-radius: 6px; font-size: 13px; font-weight: bold; cursor: pointer;`;

            const acceptBtn = document.createElement('button');
            acceptBtn.innerText = '동의하고 계속';
            acceptBtn.style.cssText = `flex: 1; background: #6366f1; color: #fff; border: none; padding: 8px 16px; border-radius: 6px; font-size: 13px; font-weight: bold; cursor: pointer;`;

            cancelBtn.onclick = () => { document.body.removeChild(overlay); resolve(false); };
            acceptBtn.onclick = () => { localStorage.setItem(STORAGE_KEY_TERMS_AGREED, 'true'); document.body.removeChild(overlay); resolve(true); };

            btnContainer.appendChild(cancelBtn);
            btnContainer.appendChild(acceptBtn);
            modal.appendChild(title);
            modal.appendChild(contentBox);
            modal.appendChild(agreementText);
            modal.appendChild(btnContainer);
            overlay.appendChild(modal);
            document.body.appendChild(overlay);
        });
    }

    // --- 파일 이름 생성기 핵심 로직 ---
    function generateFileName(extension, suffix = '') {
        let name = '';

        if (filenameMode === 'random15') {
            let result = '';
            for (let i = 0; i < 15; i++) {
                if (i === 0) result += Math.floor(Math.random() * 9) + 1;
                else result += Math.floor(Math.random() * 10);
            }
            name = result;
        } else if (filenameMode === 'sequence') {
            name = String(seqCurrent);
            seqCurrent++;
            localStorage.setItem(STORAGE_KEY_SEQ_CURRENT, seqCurrent.toString());
        } else if (filenameMode === 'prefix') {
            if (prefixPos === 'after') {
                name = `${seqCurrent}${prefixSep}${prefixVal}`;
            } else {
                name = `${prefixVal}${prefixSep}${seqCurrent}`;
            }
            seqCurrent++;
            localStorage.setItem(STORAGE_KEY_SEQ_CURRENT, seqCurrent.toString());
        } else if (filenameMode === 'random_chars') {
            const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
            let res = '';
            for (let i = 0; i < randomLen; i++) {
                res += chars.charAt(Math.floor(Math.random() * chars.length));
            }
            name = res;
        } else if (filenameMode === 'custom') {
            name = customNameVal || 'image';
        } else {
            name = String(Date.now());
        }

        return `${name}${suffix}.${extension}`;
    }

    // --- 렌치 버튼 설정/편집 툴 팝업 ---
    function showWrenchToolModal() {
        const existing = document.getElementById('nai-wrench-tool-modal');
        if (existing) existing.remove();

        const overlay = document.createElement('div');
        overlay.id = 'nai-wrench-tool-modal';
        overlay.style.cssText = `
            position: fixed; top: 0; left: 0; width: 100vw; height: 100vh;
            background: rgba(0,0,0,0.7); display: flex; align-items: center; justify-content: center;
            z-index: 999999; font-family: sans-serif;
        `;
        overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });

        const modal = document.createElement('div');
        modal.style.cssText = `
            background: #1e293b; color: #fff; width: 460px; max-width: 90vw; max-height: 85vh; overflow-y: auto;
            border-radius: 12px; padding: 22px; display: flex; flex-direction: column; gap: 14px;
            box-shadow: 0 10px 25px rgba(0,0,0,0.5); border: 1px solid rgba(255,255,255,0.15);
        `;

        const header = document.createElement('div');
        header.style.cssText = `font-weight: bold; font-size: 16px; border-bottom: 1px solid rgba(255,255,255,0.1); padding-bottom: 10px; display: flex; justify-content: space-between; align-items: center;`;
        header.innerHTML = `<span>🔧 확프 편집 및 기능 설정</span>`;
        const closeBtn = document.createElement('button');
        closeBtn.innerText = '✕';
        closeBtn.style.cssText = `background: transparent; border: none; color: #aaa; font-size: 16px; cursor: pointer;`;
        closeBtn.onclick = () => overlay.remove();
        header.appendChild(closeBtn);

        const createToggleRow = (labelText, descText, initialValue, onChange) => {
            const row = document.createElement('div');
            row.style.cssText = `display: flex; justify-content: space-between; align-items: center; background: rgba(0,0,0,0.2); padding: 10px 14px; border-radius: 8px;`;

            const info = document.createElement('div');
            info.style.cssText = `display: flex; flex-direction: column; gap: 2px;`;
            const title = document.createElement('span');
            title.innerText = labelText;
            title.style.cssText = `font-weight: bold; font-size: 13px;`;
            const desc = document.createElement('span');
            desc.innerText = descText;
            desc.style.cssText = `font-size: 11px; color: #94a3b8;`;
            info.appendChild(title);
            info.appendChild(desc);

            const toggleBtn = document.createElement('button');
            const updateToggleState = (val) => {
                toggleBtn.innerText = val ? 'ON (활성화)' : 'OFF (비활성화)';
                toggleBtn.style.cssText = `
                    background: ${val ? '#10b981' : '#64748b'}; color: #fff; border: none;
                    padding: 6px 12px; border-radius: 6px; font-weight: bold; font-size: 11px; cursor: pointer;
                    transition: background 0.2s; flex-shrink: 0;
                `;
            };
            let currentState = initialValue;
            updateToggleState(currentState);

            toggleBtn.onclick = () => {
                currentState = !currentState;
                updateToggleState(currentState);
                onChange(currentState);
                pinDownloadButtonToBottom();
            };

            row.appendChild(info);
            row.appendChild(toggleBtn);
            return row;
        };

        // --- 0. 파일 이름 설정 UI 섹션 ---
        const filenameSection = document.createElement('div');
        filenameSection.style.cssText = `display: flex; flex-direction: column; gap: 8px; background: rgba(0,0,0,0.25); padding: 12px; border-radius: 8px; border: 1px solid rgba(255,255,255,0.1);`;

        const fnTitle = document.createElement('span');
        fnTitle.innerText = '📁 다운로드 파일 이름 규칙 설정';
        fnTitle.style.cssText = `font-weight: bold; font-size: 13px; color: #38bdf8;`;
        filenameSection.appendChild(fnTitle);

        const fnSelect = document.createElement('select');
        fnSelect.style.cssText = `background: #0f172a; color: #fff; border: 1px solid rgba(255,255,255,0.2); padding: 6px; border-radius: 6px; font-size: 12px;`;

        const options = [
            { value: 'random15', label: '1. 기본 세팅 (15자 무작위 랜덤 숫자)' },
            { value: 'sequence', label: '2. 순번 (숫자 증가 및 초기화 기능)' },
            { value: 'prefix', label: '3. 접두사 + 순번 (위치 변경 및 특수문자 조합)' },
            { value: 'random_chars', label: '4. 무작위 이름 (영문 대소문자+숫자, 길이 지정)' },
            { value: 'custom', label: '5. 직접 입력' }
        ];

        options.forEach(opt => {
            const el = document.createElement('option');
            el.value = opt.value;
            el.innerText = opt.label;
            if (filenameMode === opt.value) el.selected = true;
            fnSelect.appendChild(el);
        });
        filenameSection.appendChild(fnSelect);

        // 옵션별 상세 입력 컨테이너
        const detailContainer = document.createElement('div');
        detailContainer.style.cssText = `display: flex; flex-direction: column; gap: 8px; margin-top: 4px;`;

        const renderFilenameDetails = (mode) => {
            detailContainer.innerHTML = '';

            if (mode === 'sequence' || mode === 'prefix') {
                const seqRow = document.createElement('div');
                seqRow.style.cssText = `display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 11px;`;
                seqRow.innerHTML = `<span>시작 순번 숫자:</span>`;

                const seqInput = document.createElement('input');
                seqInput.type = 'number';
                seqInput.value = seqCurrent;
                seqInput.min = '1';
                seqInput.style.cssText = `width: 80px; background: #0f172a; color: #fff; border: 1px solid rgba(255,255,255,0.2); padding: 4px; border-radius: 4px; text-align: center;`;
                seqInput.onchange = () => {
                    let v = parseInt(seqInput.value, 10);
                    if (isNaN(v) || v < 1) v = 1;
                    seqCurrent = v;
                    localStorage.setItem(STORAGE_KEY_SEQ_CURRENT, seqCurrent.toString());
                    showDownloadToast(`시작 순번이 ${seqCurrent}로 설정되었습니다.`);
                };

                const resetSeqBtn = document.createElement('button');
                resetSeqBtn.innerText = '↺ 1로 초기화';
                resetSeqBtn.style.cssText = `background: #64748b; color: #fff; border: none; padding: 4px 8px; border-radius: 4px; cursor: pointer; font-size: 11px;`;
                resetSeqBtn.onclick = () => {
                    seqCurrent = 1;
                    seqInput.value = 1;
                    localStorage.setItem(STORAGE_KEY_SEQ_CURRENT, '1');
                    showDownloadToast('순번이 1로 초기화되었습니다.');
                };

                seqRow.appendChild(seqInput);
                seqRow.appendChild(resetSeqBtn);
                detailContainer.appendChild(seqRow);
            }

            if (mode === 'prefix') {
                const preRow = document.createElement('div');
                preRow.style.cssText = `display: flex; flex-direction: column; gap: 6px; font-size: 11px;`;

                const previewSpan = document.createElement('span');
                previewSpan.style.cssText = `color: #94a3b8;`;
                const updatePreview = () => {
                    const exPrefix = prefixVal || 'image';
                    const exExample = prefixPos === 'after'
                        ? `${seqCurrent}${prefixSep}${exPrefix}`
                        : `${exPrefix}${prefixSep}${seqCurrent}`;
                    previewSpan.innerText = `접두사 / 구분자 / 위치 설정 (미리보기: ${exExample}.png)`;
                };
                updatePreview();
                preRow.appendChild(previewSpan);

                // 접두사 입력 + 특수문자 구분자
                const inputsFlex = document.createElement('div');
                inputsFlex.style.cssText = `display: flex; gap: 6px;`;

                const preInput = document.createElement('input');
                preInput.type = 'text';
                preInput.value = prefixVal;
                preInput.placeholder = '접두사 입력 (예: image)';
                preInput.style.cssText = `flex: 2; background: #0f172a; color: #fff; border: 1px solid rgba(255,255,255,0.2); padding: 4px 6px; border-radius: 4px; font-size: 12px;`;
                preInput.oninput = () => {
                    prefixVal = preInput.value;
                    localStorage.setItem(STORAGE_KEY_PREFIX_VAL, prefixVal);
                    updatePreview();
                };

                const sepSelect = document.createElement('select');
                sepSelect.title = '구분자(특수문자) 선택';
                sepSelect.style.cssText = `flex: 1; background: #0f172a; color: #fff; border: 1px solid rgba(255,255,255,0.2); padding: 4px; border-radius: 4px; font-size: 12px;`;
                ['', '-', '_', '.', '*'].forEach(sep => {
                    const opt = document.createElement('option');
                    opt.value = sep;
                    opt.innerText = sep === '' ? '(구분자 없음)' : sep;
                    if (prefixSep === sep) opt.selected = true;
                    sepSelect.appendChild(opt);
                });
                sepSelect.onchange = () => {
                    prefixSep = sepSelect.value;
                    localStorage.setItem(STORAGE_KEY_PREFIX_SEP, prefixSep);
                    updatePreview();
                };

                inputsFlex.appendChild(preInput);
                inputsFlex.appendChild(sepSelect);
                preRow.appendChild(inputsFlex);

                // 접두사 위치 선택 버튼 (접두사+순번 vs 순번+접두사)
                const posFlex = document.createElement('div');
                posFlex.style.cssText = `display: flex; gap: 6px;`;

                const btnBefore = document.createElement('button');
                const btnAfter = document.createElement('button');

                const updatePosBtns = () => {
                    btnBefore.innerText = '접두사 + 순번 (예: image_1)';
                    btnBefore.style.cssText = `flex: 1; background: ${prefixPos === 'before' ? '#3b82f6' : '#334155'}; color: #fff; border: none; padding: 5px; border-radius: 4px; font-size: 11px; font-weight: bold; cursor: pointer;`;

                    btnAfter.innerText = '순번 + 접두사 (예: 1_image)';
                    btnAfter.style.cssText = `flex: 1; background: ${prefixPos === 'after' ? '#3b82f6' : '#334155'}; color: #fff; border: none; padding: 5px; border-radius: 4px; font-size: 11px; font-weight: bold; cursor: pointer;`;
                    updatePreview();
                };

                btnBefore.onclick = () => {
                    prefixPos = 'before';
                    localStorage.setItem(STORAGE_KEY_PREFIX_POS, 'before');
                    updatePosBtns();
                };

                btnAfter.onclick = () => {
                    prefixPos = 'after';
                    localStorage.setItem(STORAGE_KEY_PREFIX_POS, 'after');
                    updatePosBtns();
                };

                updatePosBtns();
                posFlex.appendChild(btnBefore);
                posFlex.appendChild(btnAfter);
                preRow.appendChild(posFlex);

                detailContainer.appendChild(preRow);
            }

            if (mode === 'random_chars') {
                const lenRow = document.createElement('div');
                lenRow.style.cssText = `display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 11px;`;
                lenRow.innerHTML = `<span>무작위 이름 글자 수 (최대 50자):</span>`;

                const lenInput = document.createElement('input');
                lenInput.type = 'number';
                lenInput.value = randomLen;
                lenInput.min = '1';
                lenInput.max = '50';
                lenInput.style.cssText = `width: 80px; background: #0f172a; color: #fff; border: 1px solid rgba(255,255,255,0.2); padding: 4px; border-radius: 4px; text-align: center;`;
                lenInput.onchange = () => {
                    let v = parseInt(lenInput.value, 10);
                    if (isNaN(v) || v < 1) v = 1;
                    if (v > 50) v = 50;
                    randomLen = v;
                    localStorage.setItem(STORAGE_KEY_RANDOM_LEN, randomLen.toString());
                    showDownloadToast(`무작위 글자 수가 ${randomLen}자로 설정되었습니다.`);
                };

                lenRow.appendChild(lenInput);
                detailContainer.appendChild(lenRow);
            }

            if (mode === 'custom') {
                const custRow = document.createElement('div');
                custRow.style.cssText = `display: flex; flex-direction: column; gap: 4px; font-size: 11px;`;
                custRow.innerHTML = `<span>직접 입력할 파일 이름:</span>`;

                const custInput = document.createElement('input');
                custInput.type = 'text';
                custInput.value = customNameVal;
                custInput.placeholder = '저장할 파일 이름 입력';
                custInput.style.cssText = `background: #0f172a; color: #fff; border: 1px solid rgba(255,255,255,0.2); padding: 6px; border-radius: 4px; font-size: 12px;`;
                custInput.oninput = () => {
                    customNameVal = custInput.value;
                    localStorage.setItem(STORAGE_KEY_CUSTOM_NAME, customNameVal);
                };

                custRow.appendChild(custInput);
                detailContainer.appendChild(custRow);
            }
        };

        renderFilenameDetails(filenameMode);

        fnSelect.onchange = () => {
            filenameMode = fnSelect.value;
            localStorage.setItem(STORAGE_KEY_FILENAME_MODE, filenameMode);
            renderFilenameDetails(filenameMode);
            showDownloadToast('파일 이름 규칙이 변경되었습니다.');
        };

        filenameSection.appendChild(detailContainer);

        // 1. 자동 생성 다운로드 ON/OFF
        const autoGenToggleRow = createToggleRow('자동 생성 다운로드', '이미지 연속 자동 생성 및 즉시 저장 기능', autoGenEnabled, (val) => {
            autoGenEnabled = val;
            localStorage.setItem(STORAGE_KEY_AUTOGEN_ONOFF, val);
            const autoSection = document.getElementById('nai-autogen-section');
            if (autoSection) autoSection.style.display = val ? 'flex' : 'none';
            if (!val && isAutoGenerating) stopAutoGeneration('기능 비활성화로 인해 중지됨');
            showDownloadToast(`자동 생성 다운로드가 ${val ? '켜졌습니다' : '꺼졌습니다'}.`);
        });

        // 2. 업스케일 기능 ON/OFF
        const upscaleToggleRow = createToggleRow('업스케일 기능', '이미지 2배 확대 및 고화질 변환 툴 표시', upscaleEnabled, (val) => {
            upscaleEnabled = val;
            localStorage.setItem(STORAGE_KEY_UPSCALE_ONOFF, val);
            const upscaleBtnEl = document.getElementById('nai-upscale-btn');
            if (upscaleBtnEl) upscaleBtnEl.style.display = val ? 'block' : 'none';
            showDownloadToast(`업스케일 기능이 ${val ? '켜졌습니다' : '꺼졌습니다'}.`);
        });

        // 3. 편집 기능 ON/OFF
        const editToggleRow = createToggleRow('편집 기능', '이미지 비율 조절 및 편집 스튜디오 표시', editEnabled, (val) => {
            editEnabled = val;
            localStorage.setItem(STORAGE_KEY_EDIT_ONOFF, val);
            const editBtnEl = document.getElementById('nai-edit-btn');
            if (editBtnEl) editBtnEl.style.display = val ? 'block' : 'none';
            showDownloadToast(`편집 기능이 ${val ? '켜졌습니다' : '꺼졌습니다'}.`);
        });

        // 4. WebP 포맷 용량 설정
        const webpRow = document.createElement('div');
        webpRow.style.cssText = `display: flex; flex-direction: column; gap: 6px; background: rgba(0,0,0,0.2); padding: 10px 14px; border-radius: 8px;`;

        const webpLabel = document.createElement('span');
        webpLabel.innerText = 'WebP 포맷 용량 설정';
        webpLabel.style.cssText = `font-weight: bold; font-size: 13px;`;

        const webpBtnGroup = document.createElement('div');
        webpBtnGroup.style.cssText = `display: flex; gap: 8px;`;

        const btnKeep = document.createElement('button');
        const btnReduce = document.createElement('button');

        const updateWebpBtns = () => {
            btnKeep.innerText = '용량 그대로 유지 (품질 1.0)';
            btnKeep.style.cssText = `flex: 1; background: ${webpMode === 'keep' ? '#3b82f6' : '#334155'}; color: #fff; border: none; padding: 8px; border-radius: 6px; font-size: 11px; font-weight: bold; cursor: pointer;`;
            btnReduce.innerText = '용량 줄이기 (압축 최적화)';
            btnReduce.style.cssText = `flex: 1; background: ${webpMode === 'reduce' ? '#3b82f6' : '#334155'}; color: #fff; border: none; padding: 8px; border-radius: 6px; font-size: 11px; font-weight: bold; cursor: pointer;`;
        };

        btnKeep.onclick = () => { webpMode = 'keep'; localStorage.setItem(STORAGE_KEY_WEBP_MODE, 'keep'); updateWebpBtns(); showDownloadToast('WebP 용량 설정: 그대로 유지 모드'); };
        btnReduce.onclick = () => { webpMode = 'reduce'; localStorage.setItem(STORAGE_KEY_WEBP_MODE, 'reduce'); updateWebpBtns(); showDownloadToast('WebP 용량 설정: 용량 줄이기 모드'); };

        updateWebpBtns();
        webpBtnGroup.appendChild(btnKeep);
        webpBtnGroup.appendChild(btnReduce);
        webpRow.appendChild(webpLabel);
        webpRow.appendChild(webpBtnGroup);

        modal.appendChild(header);
        modal.appendChild(filenameSection);
        modal.appendChild(autoGenToggleRow);
        modal.appendChild(upscaleToggleRow);
        modal.appendChild(editToggleRow);
        modal.appendChild(webpRow);
        overlay.appendChild(modal);

        document.body.appendChild(overlay);
    }

    async function createToolbar() {
        if (document.getElementById('nai-dl-toolbar')) return;

        const toolbar = document.createElement('div');
        toolbar.id = 'nai-dl-toolbar';
        toolbar.style.cssText = `
            position: fixed; z-index: 999999; background: rgba(20, 20, 30, 0.88); backdrop-filter: blur(8px);
            border: 1px solid rgba(255, 255, 255, 0.18); padding: 8px; border-radius: 12px;
            box-shadow: 0 8px 32px rgba(0, 0, 0, 0.4); display: flex; flex-direction: column;
            align-items: stretch; gap: 6px; font-family: sans-serif; color: #fff; user-select: none; width: 90px;
        `;

        loadSavedPosition(toolbar);

        const topRow = document.createElement('div');
        topRow.style.cssText = `display: flex; justify-content: space-between; align-items: center; width: 100%;`;

        const wrenchBtn = document.createElement('button');
        wrenchBtn.innerText = '🔧';
        wrenchBtn.title = '설정 및 파일 이름 규칙 관리';
        wrenchBtn.style.cssText = `background: transparent; border: none; cursor: pointer; font-size: 14px; padding: 2px 4px; border-radius: 4px; display: flex; align-items: center; justify-content: center;`;
        wrenchBtn.addEventListener('click', (e) => { e.stopPropagation(); showWrenchToolModal(); });

        const dragHandle = document.createElement('span');
        dragHandle.innerText = '⣿⣿';
        dragHandle.title = '드래그하여 이동 (Ctrl + Enter로 위치 초기화)';
        dragHandle.style.cssText = `cursor: grab; font-size: 14px; color: #aaa; padding: 2px 0; line-height: 1; text-align: center; flex: 1;`;

        const spacer = document.createElement('span');
        spacer.style.cssText = `width: 22px;`;

        topRow.appendChild(wrenchBtn);
        topRow.appendChild(dragHandle);
        topRow.appendChild(spacer);

        const folderContainer = document.createElement('div');
        folderContainer.style.cssText = `display: flex; gap: 3px; align-items: center; width: 100%;`;

        const folderBtn = document.createElement('button');
        folderBtn.id = 'nai-folder-btn';
        folderBtn.innerText = '📁 폴더';
        folderBtn.title = '저장할 폴더 선택';
        folderBtn.style.cssText = `
            background: #475569; color: #fff; border: none; padding: 6px 4px; border-radius: 6px;
            font-weight: bold; font-size: 11px; cursor: pointer; white-space: nowrap; flex: 1; overflow: hidden; text-overflow: ellipsis; text-align: center;
        `;

        const resetFolderBtn = document.createElement('button');
        resetFolderBtn.id = 'nai-folder-reset-btn';
        resetFolderBtn.innerText = '↺';
        resetFolderBtn.title = '지정된 폴더 경로 초기화';
        resetFolderBtn.style.cssText = `background: #64748b; color: #fff; border: none; padding: 6px 8px; border-radius: 6px; font-weight: bold; font-size: 12px; cursor: pointer; display: none; flex-shrink: 0;`;

        const updateFolderUI = (handleName = null) => {
            if (handleName) {
                folderBtn.innerText = `📁 ${handleName}`;
                folderBtn.title = `저장 폴더: ${handleName}`;
                folderBtn.style.background = '#6366f1';
                resetFolderBtn.style.display = 'block';
            } else {
                folderBtn.innerText = '📁 폴더';
                folderBtn.title = '저장할 폴더 선택';
                folderBtn.style.background = '#475569';
                resetFolderBtn.style.display = 'none';
            }
        };

        const savedHandle = await loadSavedDirectoryHandle();
        if (savedHandle) {
            targetDirectoryHandle = savedHandle;
            updateFolderUI(targetDirectoryHandle.name);
        }

        folderBtn.addEventListener('click', async () => {
            if (!window.showDirectoryPicker) {
                alert('사용 중인 브라우저가 직접 폴더 저장을 지원하지 않습니다.');
                return;
            }
            try {
                targetDirectoryHandle = await window.showDirectoryPicker();
                await saveDirectoryHandle(targetDirectoryHandle);
                updateFolderUI(targetDirectoryHandle.name);
                showDownloadToast(`📁 폴더가 지정되었습니다: ${targetDirectoryHandle.name}`);
            } catch (err) {
                if (err.name === 'SecurityError' || err.message?.includes('system')) {
                    alert("⚠ 보안상 '다운로드'나 '문서' 루트 폴더는 직접 선택할 수 없습니다.\n\n해당 폴더 안에 새 폴더를 만들어 선택해주세요!");
                } else if (err.name !== 'AbortError') {
                    console.error('폴더 선택 오류:', err);
                }
            }
        });

        resetFolderBtn.addEventListener('click', async () => {
            if (confirm('지정된 폴더 설정을 해제하시겠습니까?')) {
                targetDirectoryHandle = null;
                await removeDirectoryHandle();
                updateFolderUI(null);
                showDownloadToast('🔄 폴더 경로가 초기화되었습니다.');
            }
        });

        folderContainer.appendChild(folderBtn);
        folderContainer.appendChild(resetFolderBtn);

        const formatContainer = document.createElement('div');
        formatContainer.style.cssText = `display: flex; gap: 2px; justify-content: space-between;`;

        const formatConfigs = [
            { label: 'PNG', value: 'png', color: '#3b82f6' },
            { label: 'JPG', value: 'jpg', color: '#eab308' },
            { label: 'WebP', value: 'webp', color: '#10b981' }
        ];

        formatConfigs.forEach(item => {
            const btn = document.createElement('button');
            btn.innerText = item.label;

            const updateStyle = () => {
                const isActive = selectedFormat === item.value;
                btn.style.cssText = `flex: 1; background: ${isActive ? item.color : '#334155'}; color: #fff; border: none; padding: 4px 0; border-radius: 4px; font-weight: bold; font-size: 10px; cursor: pointer;`;
            };

            btn.onclick = () => {
                selectedFormat = item.value;
                localStorage.setItem(STORAGE_KEY_FORMAT, item.value);
                Object.values(formatBtnElements).forEach(b => b.updateStyle());
            };

            btn.updateStyle = updateStyle;
            updateStyle();
            formatBtnElements[item.value] = btn;
            formatContainer.appendChild(btn);
        });

        const hr = document.createElement('hr');
        hr.style.cssText = 'border: none; border-top: 1px solid rgba(255,255,255,0.15); margin: 2px 0;';

        const autoGenSection = document.createElement('div');
        autoGenSection.id = 'nai-autogen-section';
        autoGenSection.style.cssText = `display: ${autoGenEnabled ? 'flex' : 'none'}; flex-direction: column; gap: 5px;`;

        const revokeTermsBtn = document.createElement('button');
        revokeTermsBtn.id = 'nai-revoke-terms-btn';
        revokeTermsBtn.innerText = '❌ 동의 철회';
        revokeTermsBtn.style.cssText = `background: #dc2626; color: #fff; border: none; padding: 4px; border-radius: 4px; font-size: 10px; font-weight: bold; cursor: pointer; width: 100%; display: ${localStorage.getItem(STORAGE_KEY_TERMS_AGREED) === 'true' ? 'block' : 'none'};`;
        revokeTermsBtn.addEventListener('click', () => {
            if (confirm('이용약관 동의를 철회하시겠습니까?')) {
                localStorage.removeItem(STORAGE_KEY_TERMS_AGREED);
                revokeTermsBtn.style.display = 'none';
                if (isAutoGenerating) stopAutoGeneration('약관 동의 철회');
                showDownloadToast('❌ 이용약관 동의 철회됨');
            }
        });

        const countInputLabel = document.createElement('div');
        countInputLabel.innerText = '자동 생성 개수';
        countInputLabel.style.cssText = 'font-size: 10px; color: #ccc; text-align: center;';

        const countInput = document.createElement('input');
        countInput.type = 'number';
        countInput.value = localStorage.getItem(STORAGE_KEY_AUTO_COUNT) || '4';
        countInput.min = '1'; countInput.max = '999';
        countInput.style.cssText = `background: rgba(0,0,0,0.5); border: 1px solid rgba(255,255,255,0.3); color: #fff; padding: 4px; border-radius: 4px; font-size: 12px; text-align: center; width: 100%; box-sizing: border-box;`;
        countInput.addEventListener('change', () => {
            let val = parseInt(countInput.value, 10);
            if (isNaN(val) || val < 1) val = 4;
            localStorage.setItem(STORAGE_KEY_AUTO_COUNT, val.toString());
        });

        const autoStartBtn = document.createElement('button');
        autoStartBtn.id = 'nai-auto-btn';
        autoStartBtn.innerText = '▶ 자동 생성';
        autoStartBtn.style.cssText = `background: #10b981; color: #fff; border: none; padding: 6px 4px; border-radius: 6px; font-weight: bold; font-size: 11px; cursor: pointer; width: 100%;`;

        const intervalInputLabel = document.createElement('div');
        intervalInputLabel.innerText = '생성 간격(초)';
        intervalInputLabel.style.cssText = 'font-size: 10px; color: #ccc; text-align: center; margin-top: 2px;';

        const intervalInput = document.createElement('input');
        intervalInput.type = 'number';
        intervalInput.value = localStorage.getItem(STORAGE_KEY_AUTO_INTERVAL) || '2';
        intervalInput.min = '2'; intervalInput.max = '3600';
        intervalInput.style.cssText = `background: rgba(0,0,0,0.5); border: 1px solid rgba(255,255,255,0.3); color: #fff; padding: 4px; border-radius: 4px; font-size: 12px; text-align: center; width: 100%; box-sizing: border-box;`;
        intervalInput.addEventListener('change', () => {
            let val = parseFloat(intervalInput.value);
            if (isNaN(val) || val < 2) val = 2;
            autoGenInterval = val;
            localStorage.setItem(STORAGE_KEY_AUTO_INTERVAL, val.toString());
        });

        autoStartBtn.addEventListener('click', async () => {
            if (isAutoGenerating) {
                stopAutoGeneration('사용자에 의해 중지됨');
            } else {
                if (localStorage.getItem(STORAGE_KEY_TERMS_AGREED) !== 'true') {
                    if (!await showTermsModal()) return;
                    revokeTermsBtn.style.display = 'block';
                }
                startAutoGeneration(parseInt(countInput.value, 10));
            }
        });

        const autoHr = document.createElement('hr');
        autoHr.style.cssText = 'border: none; border-top: 1px solid rgba(255,255,255,0.15); margin: 2px 0;';

        autoGenSection.appendChild(revokeTermsBtn);
        autoGenSection.appendChild(countInputLabel);
        autoGenSection.appendChild(countInput);
        autoGenSection.appendChild(autoStartBtn);
        autoGenSection.appendChild(intervalInputLabel);
        autoGenSection.appendChild(intervalInput);
        autoGenSection.appendChild(autoHr);

        const upscaleBtn = document.createElement('button');
        upscaleBtn.id = 'nai-upscale-btn';
        upscaleBtn.innerText = '⬆ 업스케일';
        upscaleBtn.style.cssText = `background: linear-gradient(135deg, #9333ea, #7e22ce); color: #fff; border: 1px solid rgba(255, 255, 255, 0.25); padding: 7px 4px; border-radius: 8px; font-weight: 800; font-size: 11px; cursor: pointer; width: 100%; display: ${upscaleEnabled ? 'block' : 'none'};`;
        upscaleBtn.onclick = () => { if (upscaleEnabled) showUpscaleMenuModal(selectedFormat, upscaleBtn); };

        const editBtn = document.createElement('button');
        editBtn.id = 'nai-edit-btn';
        editBtn.innerText = '🎨 편집';
        editBtn.style.cssText = `background: linear-gradient(135deg, #f97316, #c2410c); color: #fff; border: 1px solid rgba(255, 255, 255, 0.25); padding: 7px 4px; border-radius: 8px; font-weight: 800; font-size: 11px; cursor: pointer; width: 100%; display: ${editEnabled ? 'block' : 'none'};`;
        editBtn.onclick = () => { if (editEnabled) showEditMenuModal(); };

        const manualDlBtn = document.createElement('button');
        manualDlBtn.id = 'nai-manual-dl-btn';
        manualDlBtn.innerText = '⬇ 다운로드';
        manualDlBtn.style.cssText = `background: linear-gradient(135deg, #2563eb, #1d4ed8); color: #fff; border: 1px solid rgba(255, 255, 255, 0.25); padding: 7px 4px; border-radius: 8px; font-weight: 800; font-size: 11px; cursor: pointer; width: 100%; order: 9999;`;
        manualDlBtn.onclick = () => downloadCleanImage(selectedFormat, manualDlBtn);

        toolbar.appendChild(topRow);
        toolbar.appendChild(folderContainer);
        toolbar.appendChild(formatContainer);
        toolbar.appendChild(hr);
        toolbar.appendChild(autoGenSection);
        toolbar.appendChild(upscaleBtn);
        toolbar.appendChild(editBtn);
        toolbar.appendChild(manualDlBtn);

        document.body.appendChild(toolbar);
        pinDownloadButtonToBottom(toolbar, manualDlBtn);
        makeDraggable(toolbar, dragHandle);
    }

    function getNaiGenerateButton() {
        return Array.from(document.querySelectorAll('button')).find(b => {
            const text = b.innerText.toLowerCase();
            return text.includes('generate') || text.includes('생성');
        });
    }

    async function startAutoGeneration(targetCount) {
        if (!targetDirectoryHandle) {
            showDownloadToast('⚠ 저장 폴더를 먼저 선택해 주세요!');
            return;
        }
        const genBtn = getNaiGenerateButton();
        if (!genBtn) {
            showDownloadToast('NovelAI 생성 버튼을 찾을 수 없습니다.');
            return;
        }
        isAutoGenerating = true;
        autoGenTargetCount = targetCount;
        autoGenCurrentCount = 0;
        updateAutoButtonUI();
        showDownloadToast(`🚀 ${targetCount}장 자동 생성 시작`);
        runAutoStep();
    }

    function stopAutoGeneration(reason = '') {
        isAutoGenerating = false;
        updateAutoButtonUI();
        if (reason) showDownloadToast(`⏹ 자동 생성 중단: ${reason}`);
    }

    function updateAutoButtonUI() {
        const autoBtn = document.getElementById('nai-auto-btn');
        if (!autoBtn) return;
        if (isAutoGenerating) {
            autoBtn.innerText = `■ 중지 (${autoGenCurrentCount}/${autoGenTargetCount})`;
            autoBtn.style.background = '#ef4444';
        } else {
            autoBtn.innerText = '▶ 자동 생성';
            autoBtn.style.background = '#10b981';
        }
    }

    async function runAutoStep() {
        if (!isAutoGenerating) return;
        if (autoGenCurrentCount >= autoGenTargetCount) {
            stopAutoGeneration('');
            showDownloadToast(`🎉 총 ${autoGenTargetCount}장 자동 생성이 완료되었습니다!`);
            return;
        }

        const genBtn = getNaiGenerateButton();
        if (!genBtn || genBtn.disabled) {
            setTimeout(runAutoStep, 1000);
            return;
        }

        const prevElement = getVisibleImageElements()[0];
        const prevSrc = prevElement ? (prevElement.src || prevElement.toDataURL?.()) : null;

        genBtn.click();
        const isSuccess = await waitForNewImage(prevSrc);

        if (isSuccess && isAutoGenerating) {
            autoGenCurrentCount++;
            updateAutoButtonUI();

            const currentImg = getVisibleImageElements()[0];
            if (currentImg) {
                try {
                    const blob = await processInstantCleanBlob(currentImg, selectedFormat, false);
                    const fileName = generateFileName(selectedFormat);
                    await saveSingleBlob(blob, fileName);
                    showDownloadToast(`[${autoGenCurrentCount}/${autoGenTargetCount}] '${fileName}' 저장 완료`);
                } catch (e) {
                    console.error('자동 저장 실패:', e);
                }
            }
            setTimeout(runAutoStep, autoGenInterval * 1000);
        } else if (isAutoGenerating) {
            setTimeout(runAutoStep, 1500);
        }
    }

    function waitForNewImage(prevSrc) {
        return new Promise((resolve) => {
            let attempts = 0;
            const interval = setInterval(() => {
                attempts++;
                const genBtn = getNaiGenerateButton();
                const currentImg = getVisibleImageElements()[0];
                const currentSrc = currentImg ? (currentImg.src || currentImg.toDataURL?.()) : null;
                if (genBtn && !genBtn.disabled && currentSrc && currentSrc !== prevSrc) {
                    clearInterval(interval);
                    setTimeout(() => resolve(true), 200);
                } else if (attempts >= 240) {
                    clearInterval(interval);
                    resolve(false);
                }
            }, 500);
        });
    }

    function resetPosition(element) {
        localStorage.removeItem(STORAGE_KEY_POS);
        element.style.top = 'auto'; element.style.left = 'auto';
        element.style.bottom = '30px'; element.style.right = '30px';
    }

    function loadSavedPosition(element) {
        const savedPos = localStorage.getItem(STORAGE_KEY_POS);
        if (savedPos) {
            try {
                const { left, top } = JSON.parse(savedPos);
                element.style.left = left; element.style.top = top;
                element.style.bottom = 'auto'; element.style.right = 'auto';
                return;
            } catch (e) {}
        }
        element.style.bottom = '30px'; element.style.right = '30px';
    }

    function makeDraggable(element, handle) {
        let posX = 0, posY = 0, mouseX = 0, mouseY = 0;
        handle.onmousedown = (e) => {
            e.preventDefault();
            const rect = element.getBoundingClientRect();
            element.style.left = rect.left + 'px'; element.style.top = rect.top + 'px';
            element.style.right = 'auto'; element.style.bottom = 'auto';
            mouseX = e.clientX; mouseY = e.clientY;
            handle.style.cursor = 'grabbing';
            document.onmouseup = () => { handle.style.cursor = 'grab'; document.onmouseup = null; document.onmousemove = null; localStorage.setItem(STORAGE_KEY_POS, JSON.stringify({ left: element.style.left, top: element.style.top })); };
            document.onmousemove = (ev) => {
                ev.preventDefault();
                posX = mouseX - ev.clientX; posY = mouseY - ev.clientY;
                mouseX = ev.clientX; mouseY = ev.clientY;
                element.style.top = (element.offsetTop - posY) + 'px';
                element.style.left = (element.offsetLeft - posX) + 'px';
            };
        };
    }

    window.addEventListener('keydown', (e) => {
        if (e.ctrlKey && e.key === 'Enter') {
            const toolbar = document.getElementById('nai-dl-toolbar');
            if (toolbar) resetPosition(toolbar);
        }
    });

    function getVisibleImageElements() {
        const candidates = Array.from(document.querySelectorAll('img, canvas'));
        const screenCenterX = window.innerWidth / 2;
        const screenCenterY = window.innerHeight / 2;
        const validElements = [];

        for (const el of candidates) {
            const rect = el.getBoundingClientRect();
            if (rect.width < 100 || rect.height < 100) continue;
            if (rect.bottom < 0 || rect.top > window.innerHeight || rect.right < 0 || rect.left > window.innerWidth) continue;
            const distance = Math.hypot(screenCenterX - (rect.left + rect.width / 2), screenCenterY - (rect.top + rect.height / 2));
            validElements.push({ el, distance });
        }
        validElements.sort((a, b) => a.distance - b.distance);
        return validElements.map(item => item.el);
    }

    async function processInstantCleanBlob(targetElement, format, upscale = false) {
        let width = targetElement.naturalWidth || targetElement.width || 0;
        let height = targetElement.naturalHeight || targetElement.height || 0;
        if (!width || !height) throw new Error('이미지 크기 오류');

        const scaleFactor = upscale ? 2 : 1;
        const targetWidth = width * scaleFactor;
        const targetHeight = height * scaleFactor;

        const cleanCanvas = document.createElement('canvas');
        cleanCanvas.width = targetWidth; cleanCanvas.height = targetHeight;
        const ctx = cleanCanvas.getContext('2d');
        if (upscale) { ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high'; }

        ctx.clearRect(0, 0, targetWidth, targetHeight);
        ctx.drawImage(targetElement, 0, 0, targetWidth, targetHeight);

        try {
            const imageData = ctx.getImageData(0, 0, targetWidth, targetHeight);
            const data = imageData.data;
            for (let i = 3; i < data.length; i += 4) {
                const a = data[i];
                if (a > 0 && (a & 1) === 1) data[i] = (a === 255) ? 254 : a + 1;
            }
            ctx.putImageData(imageData, 0, 0);
        } catch (e) {}

        let mimeType = 'image/png';
        let quality = 1.0;
        if (format === 'jpg' || format === 'jpeg') mimeType = 'image/jpeg';
        else if (format === 'webp') { mimeType = 'image/webp'; quality = (webpMode === 'reduce') ? 0.85 : 1.0; }

        return new Promise((resolve, reject) => {
            cleanCanvas.toBlob((blob) => { if (blob) resolve(blob); else reject(new Error('Blob 변환 실패')); }, mimeType, quality);
        });
    }

    async function saveSingleBlob(blob, filename) {
        if (targetDirectoryHandle) {
            try {
                if (targetDirectoryHandle.queryPermission) {
                    const status = await targetDirectoryHandle.queryPermission({ mode: 'readwrite' });
                    if (status !== 'granted' && await targetDirectoryHandle.requestPermission({ mode: 'readwrite' }) !== 'granted') {
                        throw new Error('권한 거부됨');
                    }
                }
                const fileHandle = await targetDirectoryHandle.getFileHandle(filename, { create: true });
                const writable = await fileHandle.createWritable();
                await writable.write(blob);
                await writable.close();
                return true;
            } catch (err) {}
        }

        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.download = filename; link.href = url;
        document.body.appendChild(link); link.click();
        document.body.removeChild(link);
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        return false;
    }

    async function downloadCleanImage(format, btn) {
        if (btn && btn.dataset.busy === '1') return;
        const targetElements = getVisibleImageElements();
        if (targetElements.length === 0) {
            showDownloadToast('화면에서 다운로드할 이미지를 찾지 못했습니다.');
            return;
        }

        if (targetElements.length === 1) {
            if (btn) { btn.dataset.busy = '1'; btn.style.opacity = '0.6'; }
            try {
                const blob = await processInstantCleanBlob(targetElements[0], format, false);
                const fileName = generateFileName(format);
                await saveSingleBlob(blob, fileName);
                showDownloadToast(`'${fileName}' 다운로드 완료`);
            } catch (error) {
                showDownloadToast('다운로드 오류: ' + error.message);
            } finally {
                if (btn) { btn.dataset.busy = '0'; btn.style.opacity = '1.0'; }
            }
            return;
        }

        showImageSelectionModal(targetElements, format, btn, false);
    }

    function showUpscaleMenuModal(initialFormat, triggerBtn) {
        const existing = document.getElementById('nai-upscale-menu-modal');
        if (existing) existing.remove();

        const overlay = document.createElement('div');
        overlay.id = 'nai-upscale-menu-modal';
        overlay.style.cssText = `position: fixed; top: 0; left: 0; width: 100vw; height: 100vh; background: rgba(0,0,0,0.7); display: flex; align-items: center; justify-content: center; z-index: 999999; font-family: sans-serif;`;
        overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });

        const modal = document.createElement('div');
        modal.style.cssText = `background: #1e293b; color: #fff; width: 400px; max-width: 90vw; border-radius: 12px; padding: 20px; display: flex; flex-direction: column; gap: 14px; box-shadow: 0 10px 25px rgba(0,0,0,0.5); border: 1px solid rgba(255,255,255,0.1);`;

        const header = document.createElement('div');
        header.style.cssText = `font-weight: bold; font-size: 15px; border-bottom: 1px solid rgba(255,255,255,0.1); padding-bottom: 8px; text-align: center;`;
        header.innerText = '✨ 2배 업스케일 작업 방식 선택';

        const screenDetectBtn = document.createElement('button');
        screenDetectBtn.innerText = '🖥️ 화면에 감지된 이미지 업스케일';
        screenDetectBtn.style.cssText = `background: #3b82f6; color: #fff; border: none; padding: 12px; border-radius: 8px; font-weight: bold; font-size: 13px; cursor: pointer;`;
        screenDetectBtn.onclick = () => {
            overlay.remove();
            const targetElements = getVisibleImageElements();
            if (targetElements.length === 0) { showDownloadToast('화면에서 업스케일할 이미지를 찾지 못했습니다.'); return; }
            showImageSelectionModal(targetElements, initialFormat, triggerBtn, true);
        };

        const fileInsertBtn = document.createElement('button');
        fileInsertBtn.innerText = '📁 파일 이미지를 직접 삽입하여 업스케일';
        fileInsertBtn.style.cssText = `background: #8b5cf6; color: #fff; border: none; padding: 12px; border-radius: 8px; font-weight: bold; font-size: 13px; cursor: pointer;`;
        fileInsertBtn.onclick = () => {
            overlay.remove();
            const fileInput = document.createElement('input');
            fileInput.type = 'file'; fileInput.multiple = true; fileInput.accept = 'image/*';
            fileInput.onchange = async (e) => {
                const files = Array.from(e.target.files);
                if (files.length === 0) return;
                const fakeElements = [];
                for (const file of files) {
                    const img = document.createElement('img');
                    const url = URL.createObjectURL(file);
                    await new Promise((resolve) => { img.onload = () => resolve(); img.src = url; });
                    fakeElements.push(img);
                }
                showImageSelectionModal(fakeElements, initialFormat, triggerBtn, true);
            };
            document.body.appendChild(fileInput); fileInput.click(); document.body.removeChild(fileInput);
        };

        modal.appendChild(header);
        modal.appendChild(screenDetectBtn);
        modal.appendChild(fileInsertBtn);
        overlay.appendChild(modal);
        document.body.appendChild(overlay);
    }

    function showEditMenuModal() {
        const existing = document.getElementById('nai-edit-menu-modal');
        if (existing) existing.remove();

        const overlay = document.createElement('div');
        overlay.id = 'nai-edit-menu-modal';
        overlay.style.cssText = `
            position: fixed; top: 0; left: 0; width: 100vw; height: 100vh;
            background: rgba(0,0,0,0.7); display: flex; align-items: center; justify-content: center;
            z-index: 999999; font-family: sans-serif;
        `;
        overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });

        const modal = document.createElement('div');
        modal.style.cssText = `
            background: #1e293b; color: #fff; width: 420px; max-width: 90vw;
            border-radius: 12px; padding: 20px; display: flex; flex-direction: column; gap: 14px;
            box-shadow: 0 10px 25px rgba(0,0,0,0.5); border: 1px solid rgba(255,255,255,0.1);
        `;

        const header = document.createElement('div');
        header.style.cssText = `font-weight: bold; font-size: 15px; border-bottom: 1px solid rgba(255,255,255,0.1); padding-bottom: 8px; text-align: center;`;
        header.innerText = '🎨 이미지 편집 방식 선택';

        const screenDetectBtn = document.createElement('button');
        screenDetectBtn.innerText = '화면에 감지된 이미지 중 하나를 편집하시겠습니까?';
        screenDetectBtn.style.cssText = `background: #3b82f6; color: #fff; border: none; padding: 12px; border-radius: 8px; font-weight: bold; font-size: 12px; cursor: pointer; text-align: center;`;
        screenDetectBtn.onclick = () => {
            overlay.remove();
            const targetElements = getVisibleImageElements();
            if (targetElements.length === 0) {
                showDownloadToast('화면에서 편집할 이미지를 찾지 못했습니다.');
                return;
            }
            showSingleImagePickerForEdit(targetElements);
        };

        const fileInsertBtn = document.createElement('button');
        fileInsertBtn.innerText = '파일 이미지를 직접 1장 삽입하시겠습니까?';
        fileInsertBtn.style.cssText = `background: #8b5cf6; color: #fff; border: none; padding: 12px; border-radius: 8px; font-weight: bold; font-size: 12px; cursor: pointer; text-align: center;`;
        fileInsertBtn.onclick = () => {
            overlay.remove();
            showSingleFilePickerForEdit();
        };

        modal.appendChild(header);
        modal.appendChild(screenDetectBtn);
        modal.appendChild(fileInsertBtn);
        overlay.appendChild(modal);
        document.body.appendChild(overlay);
    }

    function showSingleImagePickerForEdit(targetElements) {
        const existing = document.getElementById('nai-single-picker-modal');
        if (existing) existing.remove();

        const overlay = document.createElement('div');
        overlay.id = 'nai-single-picker-modal';
        overlay.style.cssText = `
            position: fixed; top: 0; left: 0; width: 100vw; height: 100vh;
            background: rgba(0,0,0,0.7); display: flex; align-items: center; justify-content: center;
            z-index: 999999; font-family: sans-serif;
        `;
        overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });

        const modal = document.createElement('div');
        modal.style.cssText = `
            background: #1e293b; color: #fff; width: 450px; max-width: 90vw; max-height: 80vh;
            border-radius: 12px; padding: 20px; display: flex; flex-direction: column; gap: 12px;
            box-shadow: 0 10px 25px rgba(0,0,0,0.5); border: 1px solid rgba(255,255,255,0.1);
        `;

        const header = document.createElement('div');
        header.style.cssText = `font-weight: bold; font-size: 14px; border-bottom: 1px solid rgba(255,255,255,0.1); padding-bottom: 8px;`;
        header.innerText = '편집할 이미지 1장을 선택하세요';

        const listContainer = document.createElement('div');
        listContainer.style.cssText = `
            display: flex; flex-direction: column; gap: 8px; max-height: 50vh; overflow-y: auto;
            background: rgba(0,0,0,0.2); border-radius: 8px; padding: 8px;
        `;

        targetElements.forEach((el, index) => {
            const row = document.createElement('div');
            row.style.cssText = `display: flex; align-items: center; gap: 10px; background: #334155; padding: 6px 10px; border-radius: 6px; cursor: pointer;`;
            row.onmouseover = () => row.style.background = '#475569';
            row.onmouseout = () => row.style.background = '#334155';

            const thumbImg = document.createElement('img');
            thumbImg.style.cssText = `width: 44px; height: 44px; object-fit: cover; border-radius: 4px; background: #000;`;
            if (el.tagName.toLowerCase() === 'img') thumbImg.src = el.src;

            const labelText = document.createElement('span');
            labelText.style.cssText = `font-size: 12px; flex: 1; word-break: break-all;`;
            const width = el.naturalWidth || el.width || '?';
            const height = el.naturalHeight || el.height || '?';
            labelText.innerText = `이미지 #${index + 1} (${width}x${height}px)`;

            row.appendChild(thumbImg);
            row.appendChild(labelText);
            row.onclick = () => {
                overlay.remove();
                openEditorModal(el);
            };

            listContainer.appendChild(row);
        });

        modal.appendChild(header);
        modal.appendChild(listContainer);
        overlay.appendChild(modal);
        document.body.appendChild(overlay);
    }

    function showSingleFilePickerForEdit() {
        const fileInput = document.createElement('input');
        fileInput.type = 'file';
        fileInput.multiple = false;
        fileInput.accept = 'image/*';
        fileInput.style.display = 'none';

        fileInput.onchange = async (e) => {
            const file = e.target.files[0];
            if (!file) return;

            const img = document.createElement('img');
            const url = URL.createObjectURL(file);
            await new Promise((resolve) => {
                img.onload = () => resolve();
                img.src = url;
            });

            openEditorModal(img);
        };

        document.body.appendChild(fileInput);
        fileInput.click();
        document.body.removeChild(fileInput);
    }

    function openEditorModal(targetImageElement) {
        const existing = document.getElementById('nai-single-editor-modal');
        if (existing) existing.remove();

        let currentAspect = '1:1';
        let canvasWidth = 1024;
        let canvasHeight = 1024;

        const overlay = document.createElement('div');
        overlay.id = 'nai-single-editor-modal';
        overlay.style.cssText = `
            position: fixed; top: 0; left: 0; width: 100vw; height: 100vh;
            background: rgba(0,0,0,0.8); display: flex; align-items: center; justify-content: center;
            z-index: 999999; font-family: sans-serif;
        `;
        overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });

        const modal = document.createElement('div');
        modal.style.cssText = `
            background: #1e293b; color: #fff; width: 650px; max-width: 95vw; height: 600px; max-height: 90vh;
            border-radius: 12px; padding: 20px; display: flex; flex-direction: column; gap: 14px;
            box-shadow: 0 15px 35px rgba(0,0,0,0.6); border: 1px solid rgba(255,255,255,0.15);
        `;

        const header = document.createElement('div');
        header.style.cssText = `display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid rgba(255,255,255,0.1); padding-bottom: 10px;`;
        header.innerHTML = `<span style="font-weight: bold; font-size: 16px;">🎨 이미지 비율 조절 및 편집 스튜디오</span>`;

        const closeBtn = document.createElement('button');
        closeBtn.innerText = '✕';
        closeBtn.style.cssText = `background: transparent; border: none; color: #aaa; font-size: 16px; cursor: pointer;`;
        closeBtn.onclick = () => overlay.remove();
        header.appendChild(closeBtn);

        const toolbar = document.createElement('div');
        toolbar.style.cssText = `display: flex; align-items: center; justify-content: center; gap: 10px; background: rgba(0,0,0,0.2); padding: 8px 12px; border-radius: 8px;`;

        const aspectRow = document.createElement('div');
        aspectRow.style.cssText = `display: flex; align-items: center; gap: 8px; font-size: 13px;`;
        aspectRow.innerHTML = `<span>캔버스 비율:</span>`;

        const btn1to1 = document.createElement('button');
        btn1to1.innerText = '1:1 (1024x1024)';
        const btn3to4 = document.createElement('button');
        btn3to4.innerText = '3:4 (768x1024)';

        const updateAspectBtns = () => {
            btn1to1.style.cssText = `background: ${currentAspect === '1:1' ? '#3b82f6' : '#334155'}; color: #fff; border: none; padding: 6px 10px; border-radius: 6px; font-size: 12px; font-weight: bold; cursor: pointer;`;
            btn3to4.style.cssText = `background: ${currentAspect === '3:4' ? '#3b82f6' : '#334155'}; color: #fff; border: none; padding: 6px 10px; border-radius: 6px; font-size: 12px; font-weight: bold; cursor: pointer;`;
        };

        btn1to1.onclick = () => { currentAspect = '1:1'; canvasWidth = 1024; canvasHeight = 1024; updateAspectBtns(); renderPreview(); };
        btn3to4.onclick = () => { currentAspect = '3:4'; canvasWidth = 768; canvasHeight = 1024; updateAspectBtns(); renderPreview(); };
        updateAspectBtns();

        aspectRow.appendChild(btn1to1);
        aspectRow.appendChild(btn3to4);
        toolbar.appendChild(aspectRow);

        const previewContainer = document.createElement('div');
        previewContainer.style.cssText = `
            flex: 1; background: #0f172a; border-radius: 8px; display: flex; align-items: center; justify-content: center;
            position: relative; overflow: hidden; border: 1px solid rgba(255,255,255,0.1);
        `;
        const previewCanvas = document.createElement('canvas');
        previewCanvas.style.cssText = `max-width: 100%; max-height: 100%; object-fit: contain; box-shadow: 0 4px 12px rgba(0,0,0,0.5);`;
        previewContainer.appendChild(previewCanvas);

        const footer = document.createElement('div');
        footer.style.cssText = `display: flex; gap: 10px; justify-content: flex-end; border-top: 1px solid rgba(255,255,255,0.1); padding-top: 10px;`;

        const downloadBtn = document.createElement('button');
        downloadBtn.innerText = '⬇ 편집본 다운로드';
        downloadBtn.style.cssText = `background: #334155; color: #fff; border: none; padding: 8px 16px; border-radius: 6px; font-weight: bold; font-size: 12px; cursor: pointer;`;

        const injectToNAIBtn = document.createElement('button');
        injectToNAIBtn.innerText = '✨ NovelAI에 즉시 삽입 (Image2Image)';
        injectToNAIBtn.style.cssText = `background: #3b82f6; color: #fff; border: none; padding: 8px 16px; border-radius: 6px; font-weight: bold; font-size: 12px; cursor: pointer;`;

        footer.appendChild(downloadBtn);
        footer.appendChild(injectToNAIBtn);

        function renderPreview() {
            previewCanvas.width = canvasWidth;
            previewCanvas.height = canvasHeight;
            const ctx = previewCanvas.getContext('2d');
            ctx.clearRect(0, 0, canvasWidth, canvasHeight);

            const img = targetImageElement;
            const w = img.naturalWidth || img.width;
            const h = img.naturalHeight || img.height;

            const hRatio = canvasWidth / w;
            const vRatio = canvasHeight / h;
            const ratio = Math.min(hRatio, vRatio);
            const drawW = w * ratio;
            const drawH = h * ratio;
            const drawX = (canvasWidth - drawW) / 2;
            const drawY = (canvasHeight - drawH) / 2;

            ctx.drawImage(img, drawX, drawY, drawW, drawH);
        }

        renderPreview();

        async function getEditedBlob() {
            return new Promise((resolve) => {
                previewCanvas.toBlob((blob) => resolve(blob), 'image/png', 1.0);
            });
        }

        downloadBtn.onclick = async () => {
            const blob = await getEditedBlob();
            const fileName = generateFileName('png', '_edited');
            await saveSingleBlob(blob, fileName);
            showDownloadToast(`'${fileName}' 편집본이 저장되었습니다.`);
        };

        injectToNAIBtn.onclick = async () => {
            const blob = await getEditedBlob();
            const file = new File([blob], generateFileName('png', '_nai'), { type: 'image/png' });

            const fileInput = document.querySelector('input[type="file"]');
            if (fileInput) {
                const dataTransfer = new DataTransfer();
                dataTransfer.items.add(file);
                fileInput.files = dataTransfer.files;
                fileInput.dispatchEvent(new Event('change', { bubbles: true }));
                showDownloadToast('✨ NovelAI에 이미지가 성공적으로 삽입되었습니다!');
                overlay.remove();
                return;
            }

            const dropTarget = document.querySelector('[class*="drop"]') || document.body;
            const dropEvent = new DragEvent('drop', {
                bubbles: true,
                cancelable: true,
                dataTransfer: new DataTransfer()
            });
            dropEvent.dataTransfer.items.add(file);
            dropTarget.dispatchEvent(dropEvent);

            showDownloadToast('✨ NovelAI 입력창에 이미지를 전달했습니다!');
            overlay.remove();
        };

        modal.appendChild(header);
        modal.appendChild(toolbar);
        modal.appendChild(previewContainer);
        modal.appendChild(footer);
        overlay.appendChild(modal);
        document.body.appendChild(overlay);
    }

    function showImageSelectionModal(targetElements, initialFormat, triggerBtn, isUpscale = false) {
        const existingModal = document.getElementById('nai-img-select-modal');
        if (existingModal) existingModal.remove();

        let currentFormat = initialFormat;
        const titlePrefix = isUpscale ? '⬆ 업스케일 이미지 선택 (2배)' : '📷 감지된 이미지 선택';

        const overlay = document.createElement('div');
        overlay.id = 'nai-img-select-modal';
        overlay.style.cssText = `position: fixed; top: 0; left: 0; width: 100vw; height: 100vh; background: rgba(0,0,0,0.7); display: flex; align-items: center; justify-content: center; z-index: 999999; font-family: sans-serif;`;
        overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });

        const modal = document.createElement('div');
        modal.style.cssText = `background: #1e293b; color: #fff; width: 500px; max-width: 90vw; max-height: 80vh; border-radius: 12px; padding: 20px; display: flex; flex-direction: column; gap: 12px; box-shadow: 0 10px 25px rgba(0,0,0,0.5); border: 1px solid rgba(255,255,255,0.1);`;

        const header = document.createElement('div');
        header.style.cssText = `display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid rgba(255,255,255,0.1); padding-bottom: 8px;`;
        header.innerHTML = `<span style="font-weight: bold; font-size: 14px;">${titlePrefix} (${targetElements.length}장)</span>`;

        const selectCtrlRow = document.createElement('div');
        selectCtrlRow.style.cssText = `display: flex; align-items: center; justify-content: space-between; font-size: 12px;`;

        const selectAllContainer = document.createElement('label');
        selectAllContainer.style.cssText = `display: inline-flex; align-items: center; gap: 6px; cursor: pointer; user-select: none; font-size: 12px;`;
        const selectAllCheckbox = document.createElement('input');
        selectAllCheckbox.type = 'checkbox';
        selectAllCheckbox.checked = true;
        selectAllCheckbox.style.cssText = `width: 14px; height: 14px; cursor: pointer; accent-color: #6366f1; margin: 0;`;
        selectAllContainer.appendChild(selectAllCheckbox);
        selectAllContainer.appendChild(document.createTextNode('전체 선택 / 해제'));

        const formatTabContainer = document.createElement('div');
        formatTabContainer.style.cssText = `display: flex; gap: 4px;`;
        const modalFormatConfigs = [
            { label: 'PNG', value: 'png', color: '#3b82f6' },
            { label: 'JPG', value: 'jpg', color: '#eab308' },
            { label: 'WebP', value: 'webp', color: '#10b981' }
        ];

        const modalBtns = {};
        modalFormatConfigs.forEach(item => {
            const fmtBtn = document.createElement('button');
            fmtBtn.innerText = item.label;
            const updateModalBtnStyle = () => {
                const isActive = currentFormat === item.value;
                fmtBtn.style.cssText = `background: ${isActive ? item.color : '#334155'}; color: #fff; border: none; padding: 2px 8px; border-radius: 4px; font-size: 11px; font-weight: bold; cursor: pointer;`;
            };
            fmtBtn.onclick = () => {
                currentFormat = item.value;
                selectedFormat = item.value;
                localStorage.setItem(STORAGE_KEY_FORMAT, item.value);
                if (formatBtnElements[item.value]) Object.values(formatBtnElements).forEach(b => b.updateStyle());
                Object.values(modalBtns).forEach(b => b.updateModalBtnStyle());
            };
            fmtBtn.updateModalBtnStyle = updateModalBtnStyle;
            updateModalBtnStyle();
            modalBtns[item.value] = fmtBtn;
            formatTabContainer.appendChild(fmtBtn);
        });

        selectCtrlRow.appendChild(selectAllContainer);
        selectCtrlRow.appendChild(formatTabContainer);

        const listContainer = document.createElement('div');
        listContainer.style.cssText = `display: flex; flex-direction: column; gap: 8px; max-height: 50vh; overflow-y: auto; background: rgba(0,0,0,0.2); border-radius: 8px; padding: 8px;`;

        const itemCheckboxes = [];
        targetElements.forEach((el, index) => {
            const row = document.createElement('label');
            row.style.cssText = `display: flex; align-items: center; gap: 10px; background: #334155; padding: 6px 10px; border-radius: 6px; cursor: pointer; user-select: none;`;

            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox'; checkbox.checked = true;
            checkbox.style.cssText = `width: 15px; height: 15px; cursor: pointer; accent-color: #6366f1; flex-shrink: 0;`;
            itemCheckboxes.push(checkbox);

            const thumbImg = document.createElement('img');
            thumbImg.style.cssText = `width: 44px; height: 44px; object-fit: cover; border-radius: 4px; background: #000; flex-shrink: 0;`;
            if (el.tagName.toLowerCase() === 'img') thumbImg.src = el.src;
            else if (el.tagName.toLowerCase() === 'canvas') { try { thumbImg.src = el.toDataURL(); } catch (e) {} }

            const labelText = document.createElement('span');
            labelText.style.cssText = `font-size: 12px; flex: 1; word-break: break-all;`;
            const width = el.naturalWidth || el.width || '?';
            const height = el.naturalHeight || el.height || '?';
            const targetW = isUpscale ? width * 2 : width;
            const targetH = isUpscale ? height * 2 : height;
            labelText.innerText = `이미지 #${index + 1} (${width}x${height}px ➔ ${targetW}x${targetH}px)`;

            row.appendChild(checkbox);
            row.appendChild(thumbImg);
            row.appendChild(labelText);
            listContainer.appendChild(row);
        });

        selectAllCheckbox.addEventListener('change', () => {
            itemCheckboxes.forEach(cb => cb.checked = selectAllCheckbox.checked);
        });

        const btnRow = document.createElement('div');
        btnRow.style.cssText = `display: flex; gap: 8px; justify-content: flex-end; margin-top: 4px;`;

        const cancelBtn = document.createElement('button');
        cancelBtn.innerText = '취소';
        cancelBtn.style.cssText = `background: #475569; color: #fff; border: none; padding: 8px 16px; border-radius: 6px; font-size: 12px; font-weight: bold; cursor: pointer;`;
        cancelBtn.onclick = () => overlay.remove();

        const actionBtn = document.createElement('button');
        actionBtn.innerText = isUpscale ? '선택 업스케일 다운로드' : '선택 다운로드';
        actionBtn.style.cssText = `background: #3b82f6; color: #fff; border: none; padding: 8px 16px; border-radius: 6px; font-size: 12px; font-weight: bold; cursor: pointer;`;

        actionBtn.onclick = async () => {
            const selectedIndices = itemCheckboxes.map((cb, i) => cb.checked ? i : -1).filter(i => i !== -1);
            if (selectedIndices.length === 0) { alert('다운로드할 이미지를 최소 1개 이상 선택해주세요.'); return; }
            overlay.remove();
            if (triggerBtn) { triggerBtn.dataset.busy = '1'; triggerBtn.style.opacity = '0.6'; }

            try {
                for (let idx of selectedIndices) {
                    const el = targetElements[idx];
                    const blob = await processInstantCleanBlob(el, currentFormat, isUpscale);
                    const fileName = generateFileName(currentFormat, isUpscale ? '_upscaled' : '');
                    await saveSingleBlob(blob, fileName);
                    showDownloadToast(`'${fileName}'이 저장되었습니다.`);
                    if (selectedIndices.length > 1) await new Promise(r => setTimeout(r, 150));
                }
            } catch (error) {
                showDownloadToast('오류 발생: ' + error.message);
            } finally {
                if (triggerBtn) { triggerBtn.dataset.busy = '0'; triggerBtn.style.opacity = '1.0'; }
            }
        };

        btnRow.appendChild(cancelBtn);
        btnRow.appendChild(actionBtn);
        modal.appendChild(header);
        modal.appendChild(selectCtrlRow);
        modal.appendChild(listContainer);
        modal.appendChild(btnRow);
        overlay.appendChild(modal);
        document.body.appendChild(overlay);
    }

    createToolbar();
})();
