// KCL Cloudflare API shim
// 기존 프론트엔드의 google.script.run 형태 호출을 Cloudflare Functions fetch 호출로 변환합니다.
(function () {
  if (typeof window === 'undefined') return;
  var API_TIMEOUT_MS = 60000;
  var API_MAX_ATTEMPTS = 6;
  var pendingListReads_ = new Map();
  var readGeneration_ = 0;

  function isRetrySafeAction_(action) {
    return /^(ping|get|list|load|fetch|search|validate|check|generate)/i.test(String(action || '')) ||
      [
        'submitScores', 'submitWithSignature',
        'updateReviewRow', 'updateReviewStatus', 'updateReviewStatusBatch',
        'markMobCalibrationChecked', 'markIkrcCalibrationChecked',
        'updateCompetitionAdminSettings', 'saveIkrcStationSettings', 'saveKcrStationSettings'
      ].indexOf(String(action || '')) >= 0;
  }

  function retryDelay_(attempt, serverDelayMs) {
    var delays = [0, 350, 900, 1800, 3000, 5000];
    var delay = delays[Math.min(Math.max(0, Number(attempt) || 0), delays.length - 1)];
    if (Number(serverDelayMs) > delay) delay = Math.min(8000, Number(serverDelayMs));
    // Spread reconnection attempts across devices after a transient outage.
    if (delay > 0) delay += Math.floor(Math.random() * 250);
    return new Promise(function(resolve){ setTimeout(resolve, delay); });
  }

  function retryAfterMs_(res) {
    var raw = res && res.headers && typeof res.headers.get === 'function' ? res.headers.get('Retry-After') : '';
    if (!raw) return 0;
    var seconds = Number(raw);
    if (isFinite(seconds) && seconds >= 0) return seconds * 1000;
    var dateMs = Date.parse(raw);
    return isNaN(dateMs) ? 0 : Math.max(0, dateMs - Date.now());
  }

  function retryableError_(message, originalError) {
    var error = new Error(message);
    error.retryable = true;
    error.originalError = originalError || null;
    return error;
  }

  function callRpcOnce_(action, args, attempt) {
    var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = controller ? setTimeout(function(){ try { controller.abort(); } catch(e){} }, API_TIMEOUT_MS) : null;
    return fetch('/api/rpc?attempt=' + encodeURIComponent(String((Number(attempt) || 0) + 1)) + '&_=' + Date.now(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: action, args: Array.prototype.slice.call(args || []) }),
      signal: controller ? controller.signal : undefined,
      credentials: 'same-origin',
      cache: 'no-store'
    }).then(function (res) {
      return res.text().then(function (txt) {
        // Headers arriving does not mean the body finished. Keep the deadline
        // active until the complete response is available.
        if (timer) clearTimeout(timer);
        var data;
        try { data = JSON.parse(txt); }
        catch (e) {
          var parseError = new Error('서버 연결이 일시적으로 불안정합니다. 입력 내용은 보존되어 있으며 자동으로 다시 연결합니다. (HTTP ' + res.status + ')');
          parseError.retryable = true;
          parseError.httpStatus = res.status;
          throw parseError;
        }
        if (!res.ok) {
          if (res.status === 404 || res.status === 405) {
            throw new Error('Cloudflare Pages Functions가 연결되지 않았습니다. public 폴더만 정적 업로드하지 말고, functions 폴더가 포함된 프로젝트 전체를 GitHub/Cloudflare Pages로 배포해주세요. (/api/rpc ' + res.status + ')');
          }
          var httpError = new Error(data && data.message ? data.message : ('HTTP ' + res.status));
          httpError.retryable = [408, 425, 429, 500, 502, 503, 504].indexOf(res.status) >= 0;
          httpError.retryAfterMs = retryAfterMs_(res);
          throw httpError;
        }
        if (!data || typeof data !== 'object' || Array.isArray(data) || typeof data.success !== 'boolean') {
          throw retryableError_('서버 응답이 완전하지 않습니다. 입력 내용은 유지되며 다시 연결합니다.');
        }
        return data;
      });
    }).catch(function (err) {
      if (timer) clearTimeout(timer);
      if (err && err.name === 'AbortError') {
        throw retryableError_('서버 응답이 지연되고 있습니다. 입력 내용은 보존되어 있으며 자동으로 다시 연결합니다.', err);
      }
      if (!navigator.onLine) {
        throw new Error('인터넷 연결이 끊긴 상태입니다. 연결을 확인한 뒤 다시 시도해주세요.');
      }
      if (err && (err.retryable || err.name === 'TypeError' || /network|fetch|connection/i.test(String(err.message || '')))) {
        err.retryable = true;
      }
      throw err;
    });
  }

  function callRpc(action, args) {
    if(window.KCLRolePreviewFrame)return Promise.resolve({success:false,code:'PREVIEW_ONLY',message:'미리보기에서는 서버에 연결하지 않습니다.'});
    // A retry must send the first request exactly, even if the active form or
    // nested tag arrays change while the network is recovering.
    var serializedArgs;
    try {
      serializedArgs = JSON.stringify(Array.prototype.slice.call(args || []));
      args = JSON.parse(serializedArgs);
    } catch (error) {
      return Promise.reject(new Error('전송할 내용을 확인하지 못했습니다. 입력 내용을 확인한 뒤 다시 시도해주세요.'));
    }
    var sharedRead = ['getReviewList', 'getRanking', 'getRankingDetail'].indexOf(action) >= 0;
    var mutation = !/^(ping|get|list|load|fetch|search|validate|check|generate)/i.test(String(action || ''));
    if (mutation) readGeneration_++;
    var key = '';
    if (sharedRead) {
      // In-flight only, never a stale-result cache. Include the full actor,
      // competition, round and detail scope; snapshot inputs before retries.
      key = readGeneration_ + ':' + action + ':' + serializedArgs;
      if (pendingListReads_.has(key)) return pendingListReads_.get(key).then(copyReadResult_);
    }
    function run(attempt) {
      return callRpcOnce_(action, args, attempt).catch(function(err){
        if (!(err && err.retryable) || !isRetrySafeAction_(action) || attempt + 1 >= API_MAX_ATTEMPTS) throw err;
        return retryDelay_(attempt + 1, err && err.retryAfterMs).then(function(){ return run(attempt + 1); });
      });
    }
    var finishMotion;
    try { finishMotion = window.KCLPageMotion?.track?.(action); } catch (_) {}
    function settleMotion(ok) {
      try { if (finishMotion) finishMotion(ok); } catch (_) {}
    }
    var promise = run(0).then(function(data){
      settleMotion(data && data.success === true);
      if (sharedRead) pendingListReads_.delete(key);
      if (mutation) readGeneration_++;
      if (data.success && typeof window.KCLInvalidateEvaluationViews === 'function' &&
        ['submitScores','submitWithSignature','updateReviewRow','updateReviewStatus','updateReviewStatusBatch','returnFinalEvaluations','resubmitFinalEvaluations','deleteReviewRow'].includes(action)) {
        var subject=args[0];
        window.KCLInvalidateEvaluationViews(typeof subject==='string'?subject:subject&&(subject.competitionCode||subject.compCode||subject.code));
      }
      return data;
    }, function(error){
      settleMotion(false);
      if (sharedRead) pendingListReads_.delete(key);
      if (mutation) readGeneration_++;
      throw error;
    });
    if (sharedRead) {
      pendingListReads_.set(key, promise);
      return promise.then(copyReadResult_);
    }
    return promise;
  }

  function copyReadResult_(data) {
    // UI renderers may enrich their own response. Do not share mutable rows.
    return JSON.parse(JSON.stringify(data));
  }

  function createRunner(successHandler, failureHandler) {
    var runner = {};
    runner.withSuccessHandler = function (fn) { return createRunner(fn, failureHandler); };
    runner.withFailureHandler = function (fn) { return createRunner(successHandler, fn); };
    return new Proxy(runner, {
      get: function (target, prop) {
        if (prop in target) return target[prop];
        if (typeof prop !== 'string') return target[prop];
        return function () {
          var args = Array.prototype.slice.call(arguments);
          // Capture the round once, before any network retries or live configuration refreshes.
          if ((prop === 'submitScores' || prop === 'submitWithSignature') && args[0] && typeof window.kclEvaluationSubmissionContext_ === 'function') {
            var context = window.kclEvaluationSubmissionContext_();
            var code = String(args[0].competitionCode || args[0].code || '').toUpperCase();
            if (context && context.code === code && context.round && !args[0].round && !args[0].currentRound) {
              args[0] = Object.assign({}, args[0], {round:context.round});
            }
          }
          if(prop==='getConfig'&&window._paperEntryFrameContext&&window._judge)args=[{judgeToken:window._judge.judgeToken}];
          callRpc(prop, args)
            .then(function (data) {
              try {
                if((prop==='submitScores'||prop==='submitWithSignature')&&data&&data.success&&window._paperEntryFrameContext&&window.parent!==window)window.parent.postMessage({type:'kcl-paper-submitted',inserted:data.idempotent?0:Number(data.inserted||0)},window.location.origin);
                if ((prop === 'submitScores' || prop === 'submitWithSignature') && data && data.success && typeof window.kclClearActiveEvalDraftAfterSubmit === 'function') {
                  window.kclClearActiveEvalDraftAfterSubmit(args && args[0]);
                }
              } catch(e) {}
              if (typeof successHandler === 'function') successHandler(data);
            })
            .catch(function (err) {
              if (typeof failureHandler === 'function') failureHandler(err);
              else console.error('[KCL API]', prop, err);
            });
        };
      }
    });
  }

  window.google = window.google || {};
  window.google.script = window.google.script || {};
  window.google.script.run = createRunner(null, null);
})();
