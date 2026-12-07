#!/usr/bin/env node
"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __commonJS = (cb, mod) => function __require() {
  return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
};
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// node_modules/.pnpm/ws@8.23.1/node_modules/ws/lib/constants.js
var require_constants = __commonJS({
  "node_modules/.pnpm/ws@8.23.1/node_modules/ws/lib/constants.js"(exports2, module2) {
    "use strict";
    var BINARY_TYPES = ["nodebuffer", "arraybuffer", "fragments"];
    var hasBlob = typeof Blob !== "undefined";
    if (hasBlob) BINARY_TYPES.push("blob");
    module2.exports = {
      BINARY_TYPES,
      CLOSE_TIMEOUT: 3e4,
      EMPTY_BUFFER: Buffer.alloc(0),
      GUID: "258EAFA5-E914-47DA-95CA-C5AB0DC85B11",
      hasBlob,
      kForOnEventAttribute: Symbol("kIsForOnEventAttribute"),
      kListener: Symbol("kListener"),
      kStatusCode: Symbol("status-code"),
      kWebSocket: Symbol("websocket"),
      NOOP: () => {
      }
    };
  }
});

// node_modules/.pnpm/ws@8.23.1/node_modules/ws/lib/buffer-util.js
var require_buffer_util = __commonJS({
  "node_modules/.pnpm/ws@8.23.1/node_modules/ws/lib/buffer-util.js"(exports2, module2) {
    "use strict";
    var { websocketMask, websocketUnmask } = require("http");
    var {
      types: { isAnyArrayBuffer }
    } = require("util");
    var { EMPTY_BUFFER } = require_constants();
    var FastBuffer = Buffer[Symbol.species];
    function concat(list, totalLength) {
      if (list.length === 0) return EMPTY_BUFFER;
      if (list.length === 1) return list[0];
      const target = Buffer.allocUnsafe(totalLength);
      let offset = 0;
      for (let i = 0; i < list.length; i++) {
        const buf = list[i];
        target.set(buf, offset);
        offset += buf.length;
      }
      if (offset < totalLength) {
        return new FastBuffer(target.buffer, target.byteOffset, offset);
      }
      return target;
    }
    function _mask(source, mask2, output, offset, length) {
      for (let i = 0; i < length; i++) {
        output[offset + i] = source[i] ^ mask2[i & 3];
      }
    }
    function _unmask(buffer, mask2) {
      for (let i = 0; i < buffer.length; i++) {
        buffer[i] ^= mask2[i & 3];
      }
    }
    function toArrayBuffer(buf) {
      if (buf.length === buf.buffer.byteLength) {
        return buf.buffer;
      }
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length);
    }
    function toBuffer(data) {
      toBuffer.readOnly = true;
      if (Buffer.isBuffer(data)) return data;
      let buf;
      if (isAnyArrayBuffer(data)) {
        buf = new FastBuffer(data);
      } else if (ArrayBuffer.isView(data)) {
        buf = new FastBuffer(data.buffer, data.byteOffset, data.byteLength);
      } else {
        buf = Buffer.from(data);
        toBuffer.readOnly = false;
      }
      return buf;
    }
    module2.exports = {
      concat,
      mask: _mask,
      toArrayBuffer,
      toBuffer,
      unmask: _unmask
    };
    if (websocketMask) {
      module2.exports.mask = function(source, mask2, output, offset, length) {
        if (length < 24) _mask(source, mask2, output, offset, length);
        else websocketMask(source, mask2, output, offset, length);
      };
      module2.exports.unmask = function(buffer, mask2) {
        if (buffer.length < 24) _unmask(buffer, mask2);
        else websocketUnmask(buffer, mask2);
      };
    } else if (!process.env.WS_NO_BUFFER_UTIL) {
      try {
        const bufferUtil = require("bufferutil");
        module2.exports.mask = function(source, mask2, output, offset, length) {
          if (length < 48) _mask(source, mask2, output, offset, length);
          else bufferUtil.mask(source, mask2, output, offset, length);
        };
        module2.exports.unmask = function(buffer, mask2) {
          if (buffer.length < 32) _unmask(buffer, mask2);
          else bufferUtil.unmask(buffer, mask2);
        };
      } catch (e) {
      }
    }
  }
});

// node_modules/.pnpm/ws@8.23.1/node_modules/ws/lib/limiter.js
var require_limiter = __commonJS({
  "node_modules/.pnpm/ws@8.23.1/node_modules/ws/lib/limiter.js"(exports2, module2) {
    "use strict";
    var kDone = Symbol("kDone");
    var kRun = Symbol("kRun");
    var Limiter = class {
      /**
       * Creates a new `Limiter`.
       *
       * @param {Number} [concurrency=Infinity] The maximum number of jobs allowed
       *     to run concurrently
       */
      constructor(concurrency) {
        this[kDone] = () => {
          this.pending--;
          this[kRun]();
        };
        this.concurrency = concurrency || Infinity;
        this.jobs = [];
        this.pending = 0;
      }
      /**
       * Adds a job to the queue.
       *
       * @param {Function} job The job to run
       * @public
       */
      add(job) {
        this.jobs.push(job);
        this[kRun]();
      }
      /**
       * Removes a job from the queue and runs it if possible.
       *
       * @private
       */
      [kRun]() {
        if (this.pending === this.concurrency) return;
        if (this.jobs.length) {
          const job = this.jobs.shift();
          this.pending++;
          job(this[kDone]);
        }
      }
    };
    module2.exports = Limiter;
  }
});

// node_modules/.pnpm/ws@8.23.1/node_modules/ws/lib/permessage-deflate.js
var require_permessage_deflate = __commonJS({
  "node_modules/.pnpm/ws@8.23.1/node_modules/ws/lib/permessage-deflate.js"(exports2, module2) {
    "use strict";
    var zlib2 = require("zlib");
    var bufferUtil = require_buffer_util();
    var Limiter = require_limiter();
    var { kStatusCode } = require_constants();
    var FastBuffer = Buffer[Symbol.species];
    var TRAILER = Buffer.from([0, 0, 255, 255]);
    var kPerMessageDeflate = Symbol("permessage-deflate");
    var kTotalLength = Symbol("total-length");
    var kCallback = Symbol("callback");
    var kBuffers = Symbol("buffers");
    var kError = Symbol("error");
    var windowBitsRegex = /^(?:[89]|1[0-5])$/;
    var zlibLimiter;
    var PerMessageDeflate2 = class {
      /**
       * Creates a PerMessageDeflate instance.
       *
       * @param {Object} [options] Configuration options
       * @param {(Boolean|Number)} [options.clientMaxWindowBits] Advertise support
       *     for, or request, a custom client window size
       * @param {Boolean} [options.clientNoContextTakeover=false] Advertise/
       *     acknowledge disabling of client context takeover
       * @param {Number} [options.concurrencyLimit=10] The number of concurrent
       *     calls to zlib
       * @param {Boolean} [options.isServer=false] Create the instance in either
       *     server or client mode
       * @param {Number} [options.maxPayload=0] The maximum allowed message length
       * @param {(Boolean|Number)} [options.serverMaxWindowBits] Request/confirm the
       *     use of a custom server window size
       * @param {Boolean} [options.serverNoContextTakeover=false] Request/accept
       *     disabling of server context takeover
       * @param {Number} [options.threshold=1024] Size (in bytes) below which
       *     messages should not be compressed if context takeover is disabled
       * @param {Object} [options.zlibDeflateOptions] Options to pass to zlib on
       *     deflate
       * @param {Object} [options.zlibInflateOptions] Options to pass to zlib on
       *     inflate
       */
      constructor(options) {
        this._options = options || {};
        this._threshold = this._options.threshold !== void 0 ? this._options.threshold : 1024;
        this._maxPayload = this._options.maxPayload | 0;
        this._isServer = !!this._options.isServer;
        this._deflate = null;
        this._inflate = null;
        this.params = null;
        if (!zlibLimiter) {
          const concurrency = this._options.concurrencyLimit !== void 0 ? this._options.concurrencyLimit : 10;
          zlibLimiter = new Limiter(concurrency);
        }
      }
      /**
       * @type {String}
       */
      static get extensionName() {
        return "permessage-deflate";
      }
      /**
       * Create an extension negotiation offer.
       *
       * @return {Object} Extension parameters
       * @public
       */
      offer() {
        const params = {};
        if (this._options.serverNoContextTakeover) {
          params.server_no_context_takeover = true;
        }
        if (this._options.clientNoContextTakeover) {
          params.client_no_context_takeover = true;
        }
        if (this._options.serverMaxWindowBits) {
          params.server_max_window_bits = this._options.serverMaxWindowBits;
        }
        if (this._options.clientMaxWindowBits) {
          params.client_max_window_bits = this._options.clientMaxWindowBits;
        } else if (this._options.clientMaxWindowBits == null) {
          params.client_max_window_bits = true;
        }
        return params;
      }
      /**
       * Accept an extension negotiation offer/response.
       *
       * @param {Array} configurations The extension negotiation offers/response
       * @return {Object} Accepted configuration
       * @public
       */
      accept(configurations) {
        configurations = this.normalizeParams(configurations);
        this.params = this._isServer ? this.acceptAsServer(configurations) : this.acceptAsClient(configurations);
        return this.params;
      }
      /**
       * Releases all resources used by the extension.
       *
       * @public
       */
      cleanup() {
        if (this._inflate) {
          this._inflate.close();
          this._inflate = null;
        }
        if (this._deflate) {
          const callback = this._deflate[kCallback];
          this._deflate.close();
          this._deflate = null;
          if (callback) {
            callback(
              new Error(
                "The deflate stream was closed while data was being processed"
              )
            );
          }
        }
      }
      /**
       *  Accept an extension negotiation offer.
       *
       * @param {Array} offers The extension negotiation offers
       * @return {Object} Accepted configuration
       * @private
       */
      acceptAsServer(offers) {
        const opts = this._options;
        const accepted = offers.find((params) => {
          if (opts.serverNoContextTakeover === false && params.server_no_context_takeover || params.server_max_window_bits && (opts.serverMaxWindowBits === false || typeof opts.serverMaxWindowBits === "number" && opts.serverMaxWindowBits > params.server_max_window_bits) || typeof opts.clientMaxWindowBits === "number" && (typeof params.client_max_window_bits === "number" ? opts.clientMaxWindowBits > params.client_max_window_bits : !params.client_max_window_bits)) {
            return false;
          }
          return true;
        });
        if (!accepted) {
          throw new Error("None of the extension offers can be accepted");
        }
        if (opts.serverNoContextTakeover) {
          accepted.server_no_context_takeover = true;
        }
        if (opts.clientNoContextTakeover) {
          accepted.client_no_context_takeover = true;
        }
        if (typeof opts.serverMaxWindowBits === "number") {
          accepted.server_max_window_bits = opts.serverMaxWindowBits;
        }
        if (typeof opts.clientMaxWindowBits === "number") {
          accepted.client_max_window_bits = opts.clientMaxWindowBits;
        } else if (accepted.client_max_window_bits === true || opts.clientMaxWindowBits === false) {
          delete accepted.client_max_window_bits;
        }
        return accepted;
      }
      /**
       * Accept the extension negotiation response.
       *
       * @param {Array} response The extension negotiation response
       * @return {Object} Accepted configuration
       * @private
       */
      acceptAsClient(response) {
        const params = response[0];
        if (this._options.clientNoContextTakeover === false && params.client_no_context_takeover) {
          throw new Error('Unexpected parameter "client_no_context_takeover"');
        }
        if (!params.client_max_window_bits) {
          if (typeof this._options.clientMaxWindowBits === "number") {
            params.client_max_window_bits = this._options.clientMaxWindowBits;
          }
        } else if (this._options.clientMaxWindowBits === false || typeof this._options.clientMaxWindowBits === "number" && params.client_max_window_bits > this._options.clientMaxWindowBits) {
          throw new Error(
            'Unexpected or invalid parameter "client_max_window_bits"'
          );
        }
        return params;
      }
      /**
       * Normalize parameters.
       *
       * @param {Array} configurations The extension negotiation offers/response
       * @return {Array} The offers/response with normalized parameters
       * @private
       */
      normalizeParams(configurations) {
        configurations.forEach((params) => {
          Object.keys(params).forEach((key) => {
            let value = params[key];
            if (value.length > 1) {
              throw new Error(`Parameter "${key}" must have only a single value`);
            }
            value = value[0];
            if (key === "client_max_window_bits") {
              if (value !== true) {
                if (!windowBitsRegex.test(value)) {
                  throw new TypeError(
                    `Invalid value for parameter "${key}": ${value}`
                  );
                }
                value = +value;
              } else if (!this._isServer) {
                throw new TypeError(
                  `Invalid value for parameter "${key}": ${value}`
                );
              }
            } else if (key === "server_max_window_bits") {
              if (!windowBitsRegex.test(value)) {
                throw new TypeError(
                  `Invalid value for parameter "${key}": ${value}`
                );
              }
              value = +value;
            } else if (key === "client_no_context_takeover" || key === "server_no_context_takeover") {
              if (value !== true) {
                throw new TypeError(
                  `Invalid value for parameter "${key}": ${value}`
                );
              }
            } else {
              throw new Error(`Unknown parameter "${key}"`);
            }
            params[key] = value;
          });
        });
        return configurations;
      }
      /**
       * Decompress data. Concurrency limited.
       *
       * @param {Buffer} data Compressed data
       * @param {Boolean} fin Specifies whether or not this is the last fragment
       * @param {Function} callback Callback
       * @public
       */
      decompress(data, fin, callback) {
        zlibLimiter.add((done2) => {
          this._decompress(data, fin, (err, result) => {
            done2();
            callback(err, result);
          });
        });
      }
      /**
       * Compress data. Concurrency limited.
       *
       * @param {(Buffer|String)} data Data to compress
       * @param {Boolean} fin Specifies whether or not this is the last fragment
       * @param {Function} callback Callback
       * @public
       */
      compress(data, fin, callback) {
        zlibLimiter.add((done2) => {
          this._compress(data, fin, (err, result) => {
            done2();
            callback(err, result);
          });
        });
      }
      /**
       * Decompress data.
       *
       * @param {Buffer} data Compressed data
       * @param {Boolean} fin Specifies whether or not this is the last fragment
       * @param {Function} callback Callback
       * @private
       */
      _decompress(data, fin, callback) {
        const endpoint = this._isServer ? "client" : "server";
        if (!this._inflate) {
          const key = `${endpoint}_max_window_bits`;
          const windowBits = typeof this.params[key] !== "number" ? zlib2.Z_DEFAULT_WINDOWBITS : this.params[key];
          this._inflate = zlib2.createInflateRaw({
            ...this._options.zlibInflateOptions,
            windowBits
          });
          this._inflate[kPerMessageDeflate] = this;
          this._inflate[kTotalLength] = 0;
          this._inflate[kBuffers] = [];
          this._inflate.on("error", inflateOnError);
          this._inflate.on("data", inflateOnData);
        }
        this._inflate[kCallback] = callback;
        this._inflate.write(data);
        if (fin) this._inflate.write(TRAILER);
        this._inflate.flush(() => {
          const err = this._inflate[kError];
          if (err) {
            this._inflate.close();
            this._inflate = null;
            callback(err);
            return;
          }
          const data2 = bufferUtil.concat(
            this._inflate[kBuffers],
            this._inflate[kTotalLength]
          );
          if (this._inflate._readableState.endEmitted) {
            this._inflate.close();
            this._inflate = null;
          } else {
            this._inflate[kTotalLength] = 0;
            this._inflate[kBuffers] = [];
            if (fin && this.params[`${endpoint}_no_context_takeover`]) {
              this._inflate.reset();
            }
          }
          callback(null, data2);
        });
      }
      /**
       * Compress data.
       *
       * @param {(Buffer|String)} data Data to compress
       * @param {Boolean} fin Specifies whether or not this is the last fragment
       * @param {Function} callback Callback
       * @private
       */
      _compress(data, fin, callback) {
        const endpoint = this._isServer ? "server" : "client";
        if (!this._deflate) {
          const key = `${endpoint}_max_window_bits`;
          const windowBits = typeof this.params[key] !== "number" ? zlib2.Z_DEFAULT_WINDOWBITS : this.params[key];
          this._deflate = zlib2.createDeflateRaw({
            ...this._options.zlibDeflateOptions,
            windowBits
          });
          this._deflate[kTotalLength] = 0;
          this._deflate[kBuffers] = [];
          this._deflate.on("data", deflateOnData);
        }
        this._deflate[kCallback] = callback;
        this._deflate.write(data);
        this._deflate.flush(zlib2.Z_SYNC_FLUSH, () => {
          if (!this._deflate) {
            return;
          }
          let data2 = bufferUtil.concat(
            this._deflate[kBuffers],
            this._deflate[kTotalLength]
          );
          if (fin) {
            data2 = new FastBuffer(data2.buffer, data2.byteOffset, data2.length - 4);
          }
          this._deflate[kCallback] = null;
          this._deflate[kTotalLength] = 0;
          this._deflate[kBuffers] = [];
          if (fin && this.params[`${endpoint}_no_context_takeover`]) {
            this._deflate.reset();
          }
          callback(null, data2);
        });
      }
    };
    module2.exports = PerMessageDeflate2;
    function deflateOnData(chunk) {
      this[kBuffers].push(chunk);
      this[kTotalLength] += chunk.length;
    }
    function inflateOnData(chunk) {
      this[kTotalLength] += chunk.length;
      if (this[kPerMessageDeflate]._maxPayload < 1 || this[kTotalLength] <= this[kPerMessageDeflate]._maxPayload) {
        this[kBuffers].push(chunk);
        return;
      }
      this[kError] = new RangeError("Max payload size exceeded");
      this[kError].code = "WS_ERR_UNSUPPORTED_MESSAGE_LENGTH";
      this[kError][kStatusCode] = 1009;
      this.removeListener("data", inflateOnData);
      this.reset();
    }
    function inflateOnError(err) {
      this[kPerMessageDeflate]._inflate = null;
      if (this[kError]) {
        this[kCallback](this[kError]);
        return;
      }
      err[kStatusCode] = 1007;
      this[kCallback](err);
    }
  }
});

// node_modules/.pnpm/ws@8.23.1/node_modules/ws/lib/validation.js
var require_validation = __commonJS({
  "node_modules/.pnpm/ws@8.23.1/node_modules/ws/lib/validation.js"(exports2, module2) {
    "use strict";
    var { isUtf8 } = require("buffer");
    var { hasBlob } = require_constants();
    var tokenChars = [
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      // 0 - 15
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      // 16 - 31
      0,
      1,
      0,
      1,
      1,
      1,
      1,
      1,
      0,
      0,
      1,
      1,
      0,
      1,
      1,
      0,
      // 32 - 47
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      0,
      0,
      0,
      0,
      0,
      0,
      // 48 - 63
      0,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      // 64 - 79
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      0,
      0,
      0,
      1,
      1,
      // 80 - 95
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      // 96 - 111
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      1,
      0,
      1,
      0,
      1,
      0
      // 112 - 127
    ];
    function isValidStatusCode(code) {
      return code >= 1e3 && code <= 1014 && code !== 1004 && code !== 1005 && code !== 1006 || code >= 3e3 && code <= 4999;
    }
    function _isValidUTF8(buf) {
      const len = buf.length;
      let i = 0;
      while (i < len) {
        if ((buf[i] & 128) === 0) {
          i++;
        } else if ((buf[i] & 224) === 192) {
          if (i + 1 === len || (buf[i + 1] & 192) !== 128 || (buf[i] & 254) === 192) {
            return false;
          }
          i += 2;
        } else if ((buf[i] & 240) === 224) {
          if (i + 2 >= len || (buf[i + 1] & 192) !== 128 || (buf[i + 2] & 192) !== 128 || buf[i] === 224 && (buf[i + 1] & 224) === 128 || // Overlong
          buf[i] === 237 && (buf[i + 1] & 224) === 160) {
            return false;
          }
          i += 3;
        } else if ((buf[i] & 248) === 240) {
          if (i + 3 >= len || (buf[i + 1] & 192) !== 128 || (buf[i + 2] & 192) !== 128 || (buf[i + 3] & 192) !== 128 || buf[i] === 240 && (buf[i + 1] & 240) === 128 || // Overlong
          buf[i] === 244 && buf[i + 1] > 143 || buf[i] > 244) {
            return false;
          }
          i += 4;
        } else {
          return false;
        }
      }
      return true;
    }
    function isBlob(value) {
      return hasBlob && typeof value === "object" && typeof value.arrayBuffer === "function" && typeof value.type === "string" && typeof value.stream === "function" && (value[Symbol.toStringTag] === "Blob" || value[Symbol.toStringTag] === "File");
    }
    module2.exports = {
      isBlob,
      isValidStatusCode,
      isValidUTF8: _isValidUTF8,
      tokenChars
    };
    if (isUtf8) {
      module2.exports.isValidUTF8 = function(buf) {
        return buf.length < 24 ? _isValidUTF8(buf) : isUtf8(buf);
      };
    } else if (!process.env.WS_NO_UTF_8_VALIDATE) {
      try {
        const isValidUTF8 = require("utf-8-validate");
        module2.exports.isValidUTF8 = function(buf) {
          return buf.length < 32 ? _isValidUTF8(buf) : isValidUTF8(buf);
        };
      } catch (e) {
      }
    }
  }
});

// node_modules/.pnpm/ws@8.23.1/node_modules/ws/lib/receiver.js
var require_receiver = __commonJS({
  "node_modules/.pnpm/ws@8.23.1/node_modules/ws/lib/receiver.js"(exports2, module2) {
    "use strict";
    var { Writable } = require("stream");
    var PerMessageDeflate2 = require_permessage_deflate();
    var {
      BINARY_TYPES,
      EMPTY_BUFFER,
      kStatusCode,
      kWebSocket
    } = require_constants();
    var { concat, toArrayBuffer, unmask } = require_buffer_util();
    var { isValidStatusCode, isValidUTF8 } = require_validation();
    var FastBuffer = Buffer[Symbol.species];
    var GET_INFO = 0;
    var GET_PAYLOAD_LENGTH_16 = 1;
    var GET_PAYLOAD_LENGTH_64 = 2;
    var GET_MASK = 3;
    var GET_DATA = 4;
    var INFLATING = 5;
    var DEFER_EVENT = 6;
    var Receiver2 = class extends Writable {
      /**
       * Creates a Receiver instance.
       *
       * @param {Object} [options] Options object
       * @param {Boolean} [options.allowSynchronousEvents=true] Specifies whether
       *     any of the `'message'`, `'ping'`, and `'pong'` events can be emitted
       *     multiple times in the same tick
       * @param {String} [options.binaryType=nodebuffer] The type for binary data
       * @param {Object} [options.extensions] An object containing the negotiated
       *     extensions
       * @param {Boolean} [options.isServer=false] Specifies whether to operate in
       *     client or server mode
       * @param {Number} [options.maxBufferedChunks=0] The maximum number of
       *     buffered data chunks
       * @param {Number} [options.maxFragments=0] The maximum number of message
       *     fragments
       * @param {Number} [options.maxPayload=0] The maximum allowed message length
       * @param {Boolean} [options.skipUTF8Validation=false] Specifies whether or
       *     not to skip UTF-8 validation for text and close messages
       */
      constructor(options = {}) {
        super();
        this._allowSynchronousEvents = options.allowSynchronousEvents !== void 0 ? options.allowSynchronousEvents : true;
        this._binaryType = options.binaryType || BINARY_TYPES[0];
        this._extensions = options.extensions || {};
        this._isServer = !!options.isServer;
        this._maxBufferedChunks = options.maxBufferedChunks | 0;
        this._maxFragments = options.maxFragments | 0;
        this._maxPayload = options.maxPayload | 0;
        this._skipUTF8Validation = !!options.skipUTF8Validation;
        this[kWebSocket] = void 0;
        this._bufferedBytes = 0;
        this._buffers = [];
        this._compressed = false;
        this._payloadLength = 0;
        this._mask = void 0;
        this._fragmented = 0;
        this._masked = false;
        this._fin = false;
        this._opcode = 0;
        this._totalPayloadLength = 0;
        this._messageLength = 0;
        this._numFragments = 0;
        this._fragments = [];
        this._errored = false;
        this._loop = false;
        this._state = GET_INFO;
      }
      /**
       * Implements `Writable.prototype._write()`.
       *
       * @param {Buffer} chunk The chunk of data to write
       * @param {String} encoding The character encoding of `chunk`
       * @param {Function} cb Callback
       * @private
       */
      _write(chunk, encoding, cb) {
        if (this._opcode === 8 && this._state == GET_INFO) return cb();
        if (this._maxBufferedChunks > 0 && this._buffers.length >= this._maxBufferedChunks) {
          cb(
            this.createError(
              RangeError,
              "Too many buffered chunks",
              false,
              1008,
              "WS_ERR_TOO_MANY_BUFFERED_PARTS"
            )
          );
          return;
        }
        this._bufferedBytes += chunk.length;
        this._buffers.push(chunk);
        this.startLoop(cb);
      }
      /**
       * Consumes `n` bytes from the buffered data.
       *
       * @param {Number} n The number of bytes to consume
       * @return {Buffer} The consumed bytes
       * @private
       */
      consume(n) {
        this._bufferedBytes -= n;
        if (n === this._buffers[0].length) return this._buffers.shift();
        if (n < this._buffers[0].length) {
          const buf = this._buffers[0];
          this._buffers[0] = new FastBuffer(
            buf.buffer,
            buf.byteOffset + n,
            buf.length - n
          );
          return new FastBuffer(buf.buffer, buf.byteOffset, n);
        }
        const dst = Buffer.allocUnsafe(n);
        do {
          const buf = this._buffers[0];
          const offset = dst.length - n;
          if (n >= buf.length) {
            dst.set(this._buffers.shift(), offset);
          } else {
            dst.set(new Uint8Array(buf.buffer, buf.byteOffset, n), offset);
            this._buffers[0] = new FastBuffer(
              buf.buffer,
              buf.byteOffset + n,
              buf.length - n
            );
          }
          n -= buf.length;
        } while (n > 0);
        return dst;
      }
      /**
       * Starts the parsing loop.
       *
       * @param {Function} cb Callback
       * @private
       */
      startLoop(cb) {
        this._loop = true;
        do {
          switch (this._state) {
            case GET_INFO:
              this.getInfo(cb);
              break;
            case GET_PAYLOAD_LENGTH_16:
              this.getPayloadLength16(cb);
              break;
            case GET_PAYLOAD_LENGTH_64:
              this.getPayloadLength64(cb);
              break;
            case GET_MASK:
              this.getMask();
              break;
            case GET_DATA:
              this.getData(cb);
              break;
            case INFLATING:
            case DEFER_EVENT:
              this._loop = false;
              return;
          }
        } while (this._loop);
        if (!this._errored) cb();
      }
      /**
       * Reads the first two bytes of a frame.
       *
       * @param {Function} cb Callback
       * @private
       */
      getInfo(cb) {
        if (this._bufferedBytes < 2) {
          this._loop = false;
          return;
        }
        let buf = this._buffers[0];
        if (buf.length > 2) {
          this._bufferedBytes -= 2;
          this._buffers[0] = new FastBuffer(
            buf.buffer,
            buf.byteOffset + 2,
            buf.length - 2
          );
        } else {
          buf = this.consume(2);
        }
        if ((buf[0] & 48) !== 0) {
          const error = this.createError(
            RangeError,
            "RSV2 and RSV3 must be clear",
            true,
            1002,
            "WS_ERR_UNEXPECTED_RSV_2_3"
          );
          cb(error);
          return;
        }
        const compressed = (buf[0] & 64) === 64;
        if (compressed && !this._extensions[PerMessageDeflate2.extensionName]) {
          const error = this.createError(
            RangeError,
            "RSV1 must be clear",
            true,
            1002,
            "WS_ERR_UNEXPECTED_RSV_1"
          );
          cb(error);
          return;
        }
        this._fin = (buf[0] & 128) === 128;
        this._opcode = buf[0] & 15;
        this._payloadLength = buf[1] & 127;
        if (this._opcode === 0) {
          if (compressed) {
            const error = this.createError(
              RangeError,
              "RSV1 must be clear",
              true,
              1002,
              "WS_ERR_UNEXPECTED_RSV_1"
            );
            cb(error);
            return;
          }
          if (!this._fragmented) {
            const error = this.createError(
              RangeError,
              "invalid opcode 0",
              true,
              1002,
              "WS_ERR_INVALID_OPCODE"
            );
            cb(error);
            return;
          }
          this._opcode = this._fragmented;
        } else if (this._opcode === 1 || this._opcode === 2) {
          if (this._fragmented) {
            const error = this.createError(
              RangeError,
              `invalid opcode ${this._opcode}`,
              true,
              1002,
              "WS_ERR_INVALID_OPCODE"
            );
            cb(error);
            return;
          }
          this._compressed = compressed;
        } else if (this._opcode > 7 && this._opcode < 11) {
          if (!this._fin) {
            const error = this.createError(
              RangeError,
              "FIN must be set",
              true,
              1002,
              "WS_ERR_EXPECTED_FIN"
            );
            cb(error);
            return;
          }
          if (compressed) {
            const error = this.createError(
              RangeError,
              "RSV1 must be clear",
              true,
              1002,
              "WS_ERR_UNEXPECTED_RSV_1"
            );
            cb(error);
            return;
          }
          if (this._payloadLength > 125 || this._opcode === 8 && this._payloadLength === 1) {
            const error = this.createError(
              RangeError,
              `invalid payload length ${this._payloadLength}`,
              true,
              1002,
              "WS_ERR_INVALID_CONTROL_PAYLOAD_LENGTH"
            );
            cb(error);
            return;
          }
        } else {
          const error = this.createError(
            RangeError,
            `invalid opcode ${this._opcode}`,
            true,
            1002,
            "WS_ERR_INVALID_OPCODE"
          );
          cb(error);
          return;
        }
        if (!this._fin && !this._fragmented) this._fragmented = this._opcode;
        this._masked = (buf[1] & 128) === 128;
        if (this._isServer) {
          if (!this._masked) {
            const error = this.createError(
              RangeError,
              "MASK must be set",
              true,
              1002,
              "WS_ERR_EXPECTED_MASK"
            );
            cb(error);
            return;
          }
        } else if (this._masked) {
          const error = this.createError(
            RangeError,
            "MASK must be clear",
            true,
            1002,
            "WS_ERR_UNEXPECTED_MASK"
          );
          cb(error);
          return;
        }
        if (this._payloadLength === 126) this._state = GET_PAYLOAD_LENGTH_16;
        else if (this._payloadLength === 127) this._state = GET_PAYLOAD_LENGTH_64;
        else this.haveLength(cb);
      }
      /**
       * Gets extended payload length (7+16).
       *
       * @param {Function} cb Callback
       * @private
       */
      getPayloadLength16(cb) {
        if (this._bufferedBytes < 2) {
          this._loop = false;
          return;
        }
        this._payloadLength = this.consume(2).readUInt16BE(0);
        this.haveLength(cb);
      }
      /**
       * Gets extended payload length (7+64).
       *
       * @param {Function} cb Callback
       * @private
       */
      getPayloadLength64(cb) {
        if (this._bufferedBytes < 8) {
          this._loop = false;
          return;
        }
        const buf = this.consume(8);
        const num = buf.readUInt32BE(0);
        if (num > Math.pow(2, 53 - 32) - 1) {
          const error = this.createError(
            RangeError,
            "Unsupported WebSocket frame: payload length > 2^53 - 1",
            false,
            1009,
            "WS_ERR_UNSUPPORTED_DATA_PAYLOAD_LENGTH"
          );
          cb(error);
          return;
        }
        this._payloadLength = num * Math.pow(2, 32) + buf.readUInt32BE(4);
        this.haveLength(cb);
      }
      /**
       * Payload length has been read.
       *
       * @param {Function} cb Callback
       * @private
       */
      haveLength(cb) {
        if (this._payloadLength && this._opcode < 8) {
          this._totalPayloadLength += this._payloadLength;
          if (this._totalPayloadLength > this._maxPayload && this._maxPayload > 0) {
            const error = this.createError(
              RangeError,
              "Max payload size exceeded",
              false,
              1009,
              "WS_ERR_UNSUPPORTED_MESSAGE_LENGTH"
            );
            cb(error);
            return;
          }
        }
        if (this._masked) this._state = GET_MASK;
        else this._state = GET_DATA;
      }
      /**
       * Reads mask bytes.
       *
       * @private
       */
      getMask() {
        if (this._bufferedBytes < 4) {
          this._loop = false;
          return;
        }
        this._mask = this.consume(4);
        this._state = GET_DATA;
      }
      /**
       * Reads data bytes.
       *
       * @param {Function} cb Callback
       * @private
       */
      getData(cb) {
        let data = EMPTY_BUFFER;
        if (this._payloadLength) {
          if (this._bufferedBytes < this._payloadLength) {
            this._loop = false;
            return;
          }
          data = this.consume(this._payloadLength);
          if (this._masked && (this._mask[0] | this._mask[1] | this._mask[2] | this._mask[3]) !== 0) {
            unmask(data, this._mask);
          }
        }
        this._mask = void 0;
        if (this._opcode > 7) {
          this.controlMessage(data, cb);
          return;
        }
        if (this._maxFragments > 0 && ++this._numFragments > this._maxFragments) {
          const error = this.createError(
            RangeError,
            "Too many message fragments",
            false,
            1008,
            "WS_ERR_TOO_MANY_BUFFERED_PARTS"
          );
          cb(error);
          return;
        }
        if (this._compressed) {
          this._state = INFLATING;
          this.decompress(data, cb);
          return;
        }
        if (data.length) {
          this._messageLength = this._totalPayloadLength;
          this._fragments.push(data);
        }
        this.dataMessage(cb);
      }
      /**
       * Decompresses data.
       *
       * @param {Buffer} data Compressed data
       * @param {Function} cb Callback
       * @private
       */
      decompress(data, cb) {
        const perMessageDeflate = this._extensions[PerMessageDeflate2.extensionName];
        perMessageDeflate.decompress(data, this._fin, (err, buf) => {
          if (err) return cb(err);
          if (buf.length) {
            this._messageLength += buf.length;
            if (this._messageLength > this._maxPayload && this._maxPayload > 0) {
              const error = this.createError(
                RangeError,
                "Max payload size exceeded",
                false,
                1009,
                "WS_ERR_UNSUPPORTED_MESSAGE_LENGTH"
              );
              cb(error);
              return;
            }
            this._fragments.push(buf);
          }
          this.dataMessage(cb);
          if (this._state === GET_INFO) this.startLoop(cb);
        });
      }
      /**
       * Handles a data message.
       *
       * @param {Function} cb Callback
       * @private
       */
      dataMessage(cb) {
        if (!this._fin) {
          this._state = GET_INFO;
          return;
        }
        const messageLength = this._messageLength;
        const fragments = this._fragments;
        this._totalPayloadLength = 0;
        this._messageLength = 0;
        this._fragmented = 0;
        this._numFragments = 0;
        this._fragments = [];
        if (this._opcode === 2) {
          let data;
          if (this._binaryType === "nodebuffer") {
            data = concat(fragments, messageLength);
          } else if (this._binaryType === "arraybuffer") {
            data = toArrayBuffer(concat(fragments, messageLength));
          } else if (this._binaryType === "blob") {
            data = new Blob(fragments);
          } else {
            data = fragments;
          }
          if (this._allowSynchronousEvents) {
            this.emit("message", data, true);
            this._state = GET_INFO;
          } else {
            this._state = DEFER_EVENT;
            setImmediate(() => {
              this.emit("message", data, true);
              this._state = GET_INFO;
              this.startLoop(cb);
            });
          }
        } else {
          const buf = concat(fragments, messageLength);
          if (!this._skipUTF8Validation && !isValidUTF8(buf)) {
            const error = this.createError(
              Error,
              "invalid UTF-8 sequence",
              true,
              1007,
              "WS_ERR_INVALID_UTF8"
            );
            cb(error);
            return;
          }
          if (this._state === INFLATING || this._allowSynchronousEvents) {
            this.emit("message", buf, false);
            this._state = GET_INFO;
          } else {
            this._state = DEFER_EVENT;
            setImmediate(() => {
              this.emit("message", buf, false);
              this._state = GET_INFO;
              this.startLoop(cb);
            });
          }
        }
      }
      /**
       * Handles a control message.
       *
       * @param {Buffer} data Data to handle
       * @return {(Error|RangeError|undefined)} A possible error
       * @private
       */
      controlMessage(data, cb) {
        if (this._opcode === 8) {
          if (data.length === 0) {
            this._loop = false;
            this.emit("conclude", 1005, EMPTY_BUFFER);
            this.end();
          } else {
            const code = data.readUInt16BE(0);
            if (!isValidStatusCode(code)) {
              const error = this.createError(
                RangeError,
                `invalid status code ${code}`,
                true,
                1002,
                "WS_ERR_INVALID_CLOSE_CODE"
              );
              cb(error);
              return;
            }
            const buf = new FastBuffer(
              data.buffer,
              data.byteOffset + 2,
              data.length - 2
            );
            if (!this._skipUTF8Validation && !isValidUTF8(buf)) {
              const error = this.createError(
                Error,
                "invalid UTF-8 sequence",
                true,
                1007,
                "WS_ERR_INVALID_UTF8"
              );
              cb(error);
              return;
            }
            this._loop = false;
            this.emit("conclude", code, buf);
            this.end();
          }
          this._state = GET_INFO;
          return;
        }
        if (this._allowSynchronousEvents) {
          this.emit(this._opcode === 9 ? "ping" : "pong", data);
          this._state = GET_INFO;
        } else {
          this._state = DEFER_EVENT;
          setImmediate(() => {
            this.emit(this._opcode === 9 ? "ping" : "pong", data);
            this._state = GET_INFO;
            this.startLoop(cb);
          });
        }
      }
      /**
       * Builds an error object.
       *
       * @param {function(new:Error|RangeError)} ErrorCtor The error constructor
       * @param {String} message The error message
       * @param {Boolean} prefix Specifies whether or not to add a default prefix to
       *     `message`
       * @param {Number} statusCode The status code
       * @param {String} errorCode The exposed error code
       * @return {(Error|RangeError)} The error
       * @private
       */
      createError(ErrorCtor, message, prefix, statusCode, errorCode) {
        this._loop = false;
        this._errored = true;
        const err = new ErrorCtor(
          prefix ? `Invalid WebSocket frame: ${message}` : message
        );
        Error.captureStackTrace(err, this.createError);
        err.code = errorCode;
        err[kStatusCode] = statusCode;
        return err;
      }
    };
    module2.exports = Receiver2;
  }
});

// node_modules/.pnpm/ws@8.23.1/node_modules/ws/lib/sender.js
var require_sender = __commonJS({
  "node_modules/.pnpm/ws@8.23.1/node_modules/ws/lib/sender.js"(exports2, module2) {
    "use strict";
    var { Duplex } = require("stream");
    var { randomFillSync } = require("crypto");
    var {
      types: { isUint8Array }
    } = require("util");
    var PerMessageDeflate2 = require_permessage_deflate();
    var { EMPTY_BUFFER, kWebSocket, NOOP } = require_constants();
    var { isBlob, isValidStatusCode } = require_validation();
    var { mask: applyMask, toBuffer } = require_buffer_util();
    var kByteLength = Symbol("kByteLength");
    var maskBuffer = Buffer.alloc(4);
    var RANDOM_POOL_SIZE = 8 * 1024;
    var randomPool;
    var randomPoolPointer = RANDOM_POOL_SIZE;
    var DEFAULT = 0;
    var DEFLATING = 1;
    var GET_BLOB_DATA = 2;
    var Sender2 = class _Sender {
      /**
       * Creates a Sender instance.
       *
       * @param {Duplex} socket The connection socket
       * @param {Object} [extensions] An object containing the negotiated extensions
       * @param {Function} [generateMask] The function used to generate the masking
       *     key
       */
      constructor(socket, extensions, generateMask) {
        this._extensions = extensions || {};
        if (generateMask) {
          this._generateMask = generateMask;
          this._maskBuffer = Buffer.alloc(4);
        }
        this._socket = socket;
        this._firstFragment = true;
        this._compress = false;
        this._bufferedBytes = 0;
        this._queue = [];
        this._state = DEFAULT;
        this.onerror = NOOP;
        this[kWebSocket] = void 0;
      }
      /**
       * Frames a piece of data according to the HyBi WebSocket protocol.
       *
       * @param {(Buffer|String)} data The data to frame
       * @param {Object} options Options object
       * @param {Boolean} [options.fin=false] Specifies whether or not to set the
       *     FIN bit
       * @param {Function} [options.generateMask] The function used to generate the
       *     masking key
       * @param {Boolean} [options.mask=false] Specifies whether or not to mask
       *     `data`
       * @param {Buffer} [options.maskBuffer] The buffer used to store the masking
       *     key
       * @param {Number} options.opcode The opcode
       * @param {Boolean} [options.readOnly=false] Specifies whether `data` can be
       *     modified
       * @param {Boolean} [options.rsv1=false] Specifies whether or not to set the
       *     RSV1 bit
       * @return {(Buffer|String)[]} The framed data
       * @public
       */
      static frame(data, options) {
        let mask2;
        let merge = false;
        let offset = 2;
        let skipMasking = false;
        if (options.mask) {
          mask2 = options.maskBuffer || maskBuffer;
          if (options.generateMask) {
            options.generateMask(mask2);
          } else {
            if (randomPoolPointer === RANDOM_POOL_SIZE) {
              if (randomPool === void 0) {
                randomPool = Buffer.alloc(RANDOM_POOL_SIZE);
              }
              randomFillSync(randomPool, 0, RANDOM_POOL_SIZE);
              randomPoolPointer = 0;
            }
            mask2[0] = randomPool[randomPoolPointer++];
            mask2[1] = randomPool[randomPoolPointer++];
            mask2[2] = randomPool[randomPoolPointer++];
            mask2[3] = randomPool[randomPoolPointer++];
          }
          skipMasking = (mask2[0] | mask2[1] | mask2[2] | mask2[3]) === 0;
          offset = 6;
        }
        let dataLength;
        if (typeof data === "string") {
          if ((!options.mask || skipMasking) && options[kByteLength] !== void 0) {
            dataLength = options[kByteLength];
          } else {
            data = Buffer.from(data);
            dataLength = data.length;
          }
        } else {
          dataLength = data.length;
          merge = options.mask && options.readOnly && !skipMasking;
        }
        let payloadLength = dataLength;
        if (dataLength >= 65536) {
          offset += 8;
          payloadLength = 127;
        } else if (dataLength > 125) {
          offset += 2;
          payloadLength = 126;
        }
        const target = Buffer.allocUnsafe(merge ? dataLength + offset : offset);
        target[0] = options.fin ? options.opcode | 128 : options.opcode;
        if (options.rsv1) target[0] |= 64;
        target[1] = payloadLength;
        if (payloadLength === 126) {
          target.writeUInt16BE(dataLength, 2);
        } else if (payloadLength === 127) {
          target[2] = target[3] = 0;
          target.writeUIntBE(dataLength, 4, 6);
        }
        if (!options.mask) {
          return dataLength ? [target, data] : [target];
        }
        target[1] |= 128;
        target[offset - 4] = mask2[0];
        target[offset - 3] = mask2[1];
        target[offset - 2] = mask2[2];
        target[offset - 1] = mask2[3];
        if (!dataLength) return [target];
        if (skipMasking) return [target, data];
        if (merge) {
          applyMask(data, mask2, target, offset, dataLength);
          return [target];
        }
        applyMask(data, mask2, data, 0, dataLength);
        return [target, data];
      }
      /**
       * Sends a close message to the other peer.
       *
       * @param {Number} [code] The status code component of the body
       * @param {(String|Buffer)} [data] The message component of the body
       * @param {Boolean} [mask=false] Specifies whether or not to mask the message
       * @param {Function} [cb] Callback
       * @public
       */
      close(code, data, mask2, cb) {
        let buf;
        if (code === void 0) {
          buf = EMPTY_BUFFER;
        } else if (typeof code !== "number" || !isValidStatusCode(code)) {
          throw new TypeError("First argument must be a valid error code number");
        } else if (data === void 0 || !data.length) {
          buf = Buffer.allocUnsafe(2);
          buf.writeUInt16BE(code, 0);
        } else {
          const length = Buffer.byteLength(data);
          if (length > 123) {
            throw new RangeError("The message must not be greater than 123 bytes");
          }
          buf = Buffer.allocUnsafe(2 + length);
          buf.writeUInt16BE(code, 0);
          if (typeof data === "string") {
            buf.write(data, 2);
          } else if (isUint8Array(data)) {
            buf.set(data, 2);
          } else {
            throw new TypeError("Second argument must be a string or a Uint8Array");
          }
        }
        const options = {
          [kByteLength]: buf.length,
          fin: true,
          generateMask: this._generateMask,
          mask: mask2,
          maskBuffer: this._maskBuffer,
          opcode: 8,
          readOnly: false,
          rsv1: false
        };
        if (this._state !== DEFAULT) {
          this.enqueue([this.dispatch, buf, false, options, cb]);
        } else {
          this.sendFrame(_Sender.frame(buf, options), cb);
        }
      }
      /**
       * Sends a ping message to the other peer.
       *
       * @param {*} data The message to send
       * @param {Boolean} [mask=false] Specifies whether or not to mask `data`
       * @param {Function} [cb] Callback
       * @public
       */
      ping(data, mask2, cb) {
        let byteLength;
        let readOnly;
        if (typeof data === "string") {
          byteLength = Buffer.byteLength(data);
          readOnly = false;
        } else if (isBlob(data)) {
          byteLength = data.size;
          readOnly = false;
        } else {
          data = toBuffer(data);
          byteLength = data.length;
          readOnly = toBuffer.readOnly;
        }
        if (byteLength > 125) {
          throw new RangeError("The data size must not be greater than 125 bytes");
        }
        const options = {
          [kByteLength]: byteLength,
          fin: true,
          generateMask: this._generateMask,
          mask: mask2,
          maskBuffer: this._maskBuffer,
          opcode: 9,
          readOnly,
          rsv1: false
        };
        if (isBlob(data)) {
          if (this._state !== DEFAULT) {
            this.enqueue([this.getBlobData, data, false, options, cb]);
          } else {
            this.getBlobData(data, false, options, cb);
          }
        } else if (this._state !== DEFAULT) {
          this.enqueue([this.dispatch, data, false, options, cb]);
        } else {
          this.sendFrame(_Sender.frame(data, options), cb);
        }
      }
      /**
       * Sends a pong message to the other peer.
       *
       * @param {*} data The message to send
       * @param {Boolean} [mask=false] Specifies whether or not to mask `data`
       * @param {Function} [cb] Callback
       * @public
       */
      pong(data, mask2, cb) {
        let byteLength;
        let readOnly;
        if (typeof data === "string") {
          byteLength = Buffer.byteLength(data);
          readOnly = false;
        } else if (isBlob(data)) {
          byteLength = data.size;
          readOnly = false;
        } else {
          data = toBuffer(data);
          byteLength = data.length;
          readOnly = toBuffer.readOnly;
        }
        if (byteLength > 125) {
          throw new RangeError("The data size must not be greater than 125 bytes");
        }
        const options = {
          [kByteLength]: byteLength,
          fin: true,
          generateMask: this._generateMask,
          mask: mask2,
          maskBuffer: this._maskBuffer,
          opcode: 10,
          readOnly,
          rsv1: false
        };
        if (isBlob(data)) {
          if (this._state !== DEFAULT) {
            this.enqueue([this.getBlobData, data, false, options, cb]);
          } else {
            this.getBlobData(data, false, options, cb);
          }
        } else if (this._state !== DEFAULT) {
          this.enqueue([this.dispatch, data, false, options, cb]);
        } else {
          this.sendFrame(_Sender.frame(data, options), cb);
        }
      }
      /**
       * Sends a data message to the other peer.
       *
       * @param {*} data The message to send
       * @param {Object} options Options object
       * @param {Boolean} [options.binary=false] Specifies whether `data` is binary
       *     or text
       * @param {Boolean} [options.compress=false] Specifies whether or not to
       *     compress `data`
       * @param {Boolean} [options.fin=false] Specifies whether the fragment is the
       *     last one
       * @param {Boolean} [options.mask=false] Specifies whether or not to mask
       *     `data`
       * @param {Function} [cb] Callback
       * @public
       */
      send(data, options, cb) {
        const perMessageDeflate = this._extensions[PerMessageDeflate2.extensionName];
        let opcode = options.binary ? 2 : 1;
        let rsv1 = options.compress;
        let byteLength;
        let readOnly;
        if (typeof data === "string") {
          byteLength = Buffer.byteLength(data);
          readOnly = false;
        } else if (isBlob(data)) {
          byteLength = data.size;
          readOnly = false;
        } else {
          data = toBuffer(data);
          byteLength = data.length;
          readOnly = toBuffer.readOnly;
        }
        if (this._firstFragment) {
          this._firstFragment = false;
          if (rsv1 && perMessageDeflate && perMessageDeflate.params[perMessageDeflate._isServer ? "server_no_context_takeover" : "client_no_context_takeover"]) {
            rsv1 = byteLength >= perMessageDeflate._threshold;
          }
          this._compress = rsv1;
        } else {
          rsv1 = false;
          opcode = 0;
        }
        if (options.fin) this._firstFragment = true;
        const opts = {
          [kByteLength]: byteLength,
          fin: options.fin,
          generateMask: this._generateMask,
          mask: options.mask,
          maskBuffer: this._maskBuffer,
          opcode,
          readOnly,
          rsv1
        };
        if (isBlob(data)) {
          if (this._state !== DEFAULT) {
            this.enqueue([this.getBlobData, data, this._compress, opts, cb]);
          } else {
            this.getBlobData(data, this._compress, opts, cb);
          }
        } else if (this._state !== DEFAULT) {
          this.enqueue([this.dispatch, data, this._compress, opts, cb]);
        } else {
          this.dispatch(data, this._compress, opts, cb);
        }
      }
      /**
       * Gets the contents of a blob as binary data.
       *
       * @param {Blob} blob The blob
       * @param {Boolean} [compress=false] Specifies whether or not to compress
       *     the data
       * @param {Object} options Options object
       * @param {Boolean} [options.fin=false] Specifies whether or not to set the
       *     FIN bit
       * @param {Function} [options.generateMask] The function used to generate the
       *     masking key
       * @param {Boolean} [options.mask=false] Specifies whether or not to mask
       *     `data`
       * @param {Buffer} [options.maskBuffer] The buffer used to store the masking
       *     key
       * @param {Number} options.opcode The opcode
       * @param {Boolean} [options.readOnly=false] Specifies whether `data` can be
       *     modified
       * @param {Boolean} [options.rsv1=false] Specifies whether or not to set the
       *     RSV1 bit
       * @param {Function} [cb] Callback
       * @private
       */
      getBlobData(blob, compress, options, cb) {
        this._bufferedBytes += options[kByteLength];
        this._state = GET_BLOB_DATA;
        blob.arrayBuffer().then((arrayBuffer) => {
          if (this._socket.destroyed) {
            const err = new Error(
              "The socket was closed while the blob was being read"
            );
            process.nextTick(callCallbacks, this, err, cb);
            return;
          }
          this._bufferedBytes -= options[kByteLength];
          const data = toBuffer(arrayBuffer);
          if (!compress) {
            this._state = DEFAULT;
            this.sendFrame(_Sender.frame(data, options), cb);
            this.dequeue();
          } else {
            this.dispatch(data, compress, options, cb);
          }
        }).catch((err) => {
          process.nextTick(onError, this, err, cb);
        });
      }
      /**
       * Dispatches a message.
       *
       * @param {(Buffer|String)} data The message to send
       * @param {Boolean} [compress=false] Specifies whether or not to compress
       *     `data`
       * @param {Object} options Options object
       * @param {Boolean} [options.fin=false] Specifies whether or not to set the
       *     FIN bit
       * @param {Function} [options.generateMask] The function used to generate the
       *     masking key
       * @param {Boolean} [options.mask=false] Specifies whether or not to mask
       *     `data`
       * @param {Buffer} [options.maskBuffer] The buffer used to store the masking
       *     key
       * @param {Number} options.opcode The opcode
       * @param {Boolean} [options.readOnly=false] Specifies whether `data` can be
       *     modified
       * @param {Boolean} [options.rsv1=false] Specifies whether or not to set the
       *     RSV1 bit
       * @param {Function} [cb] Callback
       * @private
       */
      dispatch(data, compress, options, cb) {
        if (!compress) {
          this.sendFrame(_Sender.frame(data, options), cb);
          return;
        }
        const perMessageDeflate = this._extensions[PerMessageDeflate2.extensionName];
        this._bufferedBytes += options[kByteLength];
        this._state = DEFLATING;
        perMessageDeflate.compress(data, options.fin, (_, buf) => {
          if (this._socket.destroyed) {
            const err = new Error(
              "The socket was closed while data was being compressed"
            );
            callCallbacks(this, err, cb);
            return;
          }
          this._bufferedBytes -= options[kByteLength];
          this._state = DEFAULT;
          options.readOnly = false;
          this.sendFrame(_Sender.frame(buf, options), cb);
          this.dequeue();
        });
      }
      /**
       * Executes queued send operations.
       *
       * @private
       */
      dequeue() {
        while (this._state === DEFAULT && this._queue.length) {
          const params = this._queue.shift();
          this._bufferedBytes -= params[3][kByteLength];
          Reflect.apply(params[0], this, params.slice(1));
        }
      }
      /**
       * Enqueues a send operation.
       *
       * @param {Array} params Send operation parameters.
       * @private
       */
      enqueue(params) {
        this._bufferedBytes += params[3][kByteLength];
        this._queue.push(params);
      }
      /**
       * Sends a frame.
       *
       * @param {(Buffer | String)[]} list The frame to send
       * @param {Function} [cb] Callback
       * @private
       */
      sendFrame(list, cb) {
        if (list.length === 2) {
          this._socket.cork();
          this._socket.write(list[0]);
          this._socket.write(list[1], cb);
          this._socket.uncork();
        } else {
          this._socket.write(list[0], cb);
        }
      }
    };
    module2.exports = Sender2;
    function callCallbacks(sender, err, cb) {
      if (typeof cb === "function") cb(err);
      for (let i = 0; i < sender._queue.length; i++) {
        const params = sender._queue[i];
        const callback = params[params.length - 1];
        if (typeof callback === "function") callback(err);
      }
    }
    function onError(sender, err, cb) {
      callCallbacks(sender, err, cb);
      sender.onerror(err);
    }
  }
});

// node_modules/.pnpm/ws@8.23.1/node_modules/ws/lib/event-target.js
var require_event_target = __commonJS({
  "node_modules/.pnpm/ws@8.23.1/node_modules/ws/lib/event-target.js"(exports2, module2) {
    "use strict";
    var { kForOnEventAttribute, kListener } = require_constants();
    var kCode = Symbol("kCode");
    var kData = Symbol("kData");
    var kError = Symbol("kError");
    var kMessage = Symbol("kMessage");
    var kReason = Symbol("kReason");
    var kTarget = Symbol("kTarget");
    var kType = Symbol("kType");
    var kWasClean = Symbol("kWasClean");
    var Event = class {
      /**
       * Create a new `Event`.
       *
       * @param {String} type The name of the event
       * @throws {TypeError} If the `type` argument is not specified
       */
      constructor(type) {
        this[kTarget] = null;
        this[kType] = type;
      }
      /**
       * @type {*}
       */
      get target() {
        return this[kTarget];
      }
      /**
       * @type {String}
       */
      get type() {
        return this[kType];
      }
    };
    Object.defineProperty(Event.prototype, "target", { enumerable: true });
    Object.defineProperty(Event.prototype, "type", { enumerable: true });
    var CloseEvent = class extends Event {
      /**
       * Create a new `CloseEvent`.
       *
       * @param {String} type The name of the event
       * @param {Object} [options] A dictionary object that allows for setting
       *     attributes via object members of the same name
       * @param {Number} [options.code=0] The status code explaining why the
       *     connection was closed
       * @param {String} [options.reason=''] A human-readable string explaining why
       *     the connection was closed
       * @param {Boolean} [options.wasClean=false] Indicates whether or not the
       *     connection was cleanly closed
       */
      constructor(type, options = {}) {
        super(type);
        this[kCode] = options.code === void 0 ? 0 : options.code;
        this[kReason] = options.reason === void 0 ? "" : options.reason;
        this[kWasClean] = options.wasClean === void 0 ? false : options.wasClean;
      }
      /**
       * @type {Number}
       */
      get code() {
        return this[kCode];
      }
      /**
       * @type {String}
       */
      get reason() {
        return this[kReason];
      }
      /**
       * @type {Boolean}
       */
      get wasClean() {
        return this[kWasClean];
      }
    };
    Object.defineProperty(CloseEvent.prototype, "code", { enumerable: true });
    Object.defineProperty(CloseEvent.prototype, "reason", { enumerable: true });
    Object.defineProperty(CloseEvent.prototype, "wasClean", { enumerable: true });
    var ErrorEvent = class extends Event {
      /**
       * Create a new `ErrorEvent`.
       *
       * @param {String} type The name of the event
       * @param {Object} [options] A dictionary object that allows for setting
       *     attributes via object members of the same name
       * @param {*} [options.error=null] The error that generated this event
       * @param {String} [options.message=''] The error message
       */
      constructor(type, options = {}) {
        super(type);
        this[kError] = options.error === void 0 ? null : options.error;
        this[kMessage] = options.message === void 0 ? "" : options.message;
      }
      /**
       * @type {*}
       */
      get error() {
        return this[kError];
      }
      /**
       * @type {String}
       */
      get message() {
        return this[kMessage];
      }
    };
    Object.defineProperty(ErrorEvent.prototype, "error", { enumerable: true });
    Object.defineProperty(ErrorEvent.prototype, "message", { enumerable: true });
    var MessageEvent = class extends Event {
      /**
       * Create a new `MessageEvent`.
       *
       * @param {String} type The name of the event
       * @param {Object} [options] A dictionary object that allows for setting
       *     attributes via object members of the same name
       * @param {*} [options.data=null] The message content
       */
      constructor(type, options = {}) {
        super(type);
        this[kData] = options.data === void 0 ? null : options.data;
      }
      /**
       * @type {*}
       */
      get data() {
        return this[kData];
      }
    };
    Object.defineProperty(MessageEvent.prototype, "data", { enumerable: true });
    var EventTarget = {
      /**
       * Register an event listener.
       *
       * @param {String} type A string representing the event type to listen for
       * @param {(Function|Object)} handler The listener to add
       * @param {Object} [options] An options object specifies characteristics about
       *     the event listener
       * @param {Boolean} [options.once=false] A `Boolean` indicating that the
       *     listener should be invoked at most once after being added. If `true`,
       *     the listener would be automatically removed when invoked.
       * @public
       */
      addEventListener(type, handler, options = {}) {
        for (const listener of this.listeners(type)) {
          if (!options[kForOnEventAttribute] && listener[kListener] === handler && !listener[kForOnEventAttribute]) {
            return;
          }
        }
        let wrapper;
        if (type === "message") {
          wrapper = function onMessage(data, isBinary) {
            const event = new MessageEvent("message", {
              data: isBinary ? data : data.toString()
            });
            event[kTarget] = this;
            callListener(handler, this, event);
          };
        } else if (type === "close") {
          wrapper = function onClose(code, message) {
            const event = new CloseEvent("close", {
              code,
              reason: message.toString(),
              wasClean: this._closeFrameReceived && this._closeFrameSent
            });
            event[kTarget] = this;
            callListener(handler, this, event);
          };
        } else if (type === "error") {
          wrapper = function onError(error) {
            const event = new ErrorEvent("error", {
              error,
              message: error.message
            });
            event[kTarget] = this;
            callListener(handler, this, event);
          };
        } else if (type === "open") {
          wrapper = function onOpen() {
            const event = new Event("open");
            event[kTarget] = this;
            callListener(handler, this, event);
          };
        } else {
          return;
        }
        wrapper[kForOnEventAttribute] = !!options[kForOnEventAttribute];
        wrapper[kListener] = handler;
        if (options.once) {
          this.once(type, wrapper);
        } else {
          this.on(type, wrapper);
        }
      },
      /**
       * Remove an event listener.
       *
       * @param {String} type A string representing the event type to remove
       * @param {(Function|Object)} handler The listener to remove
       * @public
       */
      removeEventListener(type, handler) {
        for (const listener of this.listeners(type)) {
          if (listener[kListener] === handler && !listener[kForOnEventAttribute]) {
            this.removeListener(type, listener);
            break;
          }
        }
      }
    };
    module2.exports = {
      CloseEvent,
      ErrorEvent,
      Event,
      EventTarget,
      MessageEvent
    };
    function callListener(listener, thisArg, event) {
      if (typeof listener === "object" && listener.handleEvent) {
        listener.handleEvent.call(listener, event);
      } else {
        listener.call(thisArg, event);
      }
    }
  }
});

// node_modules/.pnpm/ws@8.23.1/node_modules/ws/lib/extension.js
var require_extension = __commonJS({
  "node_modules/.pnpm/ws@8.23.1/node_modules/ws/lib/extension.js"(exports2, module2) {
    "use strict";
    var { tokenChars } = require_validation();
    function push(dest, name, elem) {
      if (dest[name] === void 0) dest[name] = [elem];
      else dest[name].push(elem);
    }
    function parse2(header) {
      const offers = /* @__PURE__ */ Object.create(null);
      let params = /* @__PURE__ */ Object.create(null);
      let mustUnescape = false;
      let isEscaping = false;
      let inQuotes = false;
      let extensionName;
      let paramName;
      let start = -1;
      let code = -1;
      let end = -1;
      let i = 0;
      for (; i < header.length; i++) {
        code = header.charCodeAt(i);
        if (extensionName === void 0) {
          if (end === -1 && tokenChars[code] === 1) {
            if (start === -1) start = i;
          } else if (i !== 0 && (code === 32 || code === 9)) {
            if (end === -1 && start !== -1) end = i;
          } else if (code === 59 || code === 44) {
            if (start === -1) {
              throw new SyntaxError(`Unexpected character at index ${i}`);
            }
            if (end === -1) end = i;
            const name = header.slice(start, end);
            if (code === 44) {
              push(offers, name, params);
              params = /* @__PURE__ */ Object.create(null);
            } else {
              extensionName = name;
            }
            start = end = -1;
          } else {
            throw new SyntaxError(`Unexpected character at index ${i}`);
          }
        } else if (paramName === void 0) {
          if (end === -1 && tokenChars[code] === 1) {
            if (start === -1) start = i;
          } else if (code === 32 || code === 9) {
            if (end === -1 && start !== -1) end = i;
          } else if (code === 59 || code === 44) {
            if (start === -1) {
              throw new SyntaxError(`Unexpected character at index ${i}`);
            }
            if (end === -1) end = i;
            push(params, header.slice(start, end), true);
            if (code === 44) {
              push(offers, extensionName, params);
              params = /* @__PURE__ */ Object.create(null);
              extensionName = void 0;
            }
            start = end = -1;
          } else if (code === 61 && start !== -1 && end === -1) {
            paramName = header.slice(start, i);
            start = end = -1;
          } else {
            throw new SyntaxError(`Unexpected character at index ${i}`);
          }
        } else {
          if (isEscaping) {
            if (tokenChars[code] !== 1) {
              throw new SyntaxError(`Unexpected character at index ${i}`);
            }
            if (start === -1) start = i;
            else if (!mustUnescape) mustUnescape = true;
            isEscaping = false;
          } else if (inQuotes) {
            if (tokenChars[code] === 1) {
              if (start === -1) start = i;
            } else if (code === 34 && start !== -1) {
              inQuotes = false;
              end = i;
            } else if (code === 92) {
              isEscaping = true;
            } else {
              throw new SyntaxError(`Unexpected character at index ${i}`);
            }
          } else if (code === 34 && header.charCodeAt(i - 1) === 61) {
            inQuotes = true;
          } else if (end === -1 && tokenChars[code] === 1) {
            if (start === -1) start = i;
          } else if (start !== -1 && (code === 32 || code === 9)) {
            if (end === -1) end = i;
          } else if (code === 59 || code === 44) {
            if (start === -1) {
              throw new SyntaxError(`Unexpected character at index ${i}`);
            }
            if (end === -1) end = i;
            let value = header.slice(start, end);
            if (mustUnescape) {
              value = value.replace(/\\/g, "");
              mustUnescape = false;
            }
            push(params, paramName, value);
            if (code === 44) {
              push(offers, extensionName, params);
              params = /* @__PURE__ */ Object.create(null);
              extensionName = void 0;
            }
            paramName = void 0;
            start = end = -1;
          } else {
            throw new SyntaxError(`Unexpected character at index ${i}`);
          }
        }
      }
      if (start === -1 || inQuotes || code === 32 || code === 9) {
        throw new SyntaxError("Unexpected end of input");
      }
      if (end === -1) end = i;
      const token = header.slice(start, end);
      if (extensionName === void 0) {
        push(offers, token, params);
      } else {
        if (paramName === void 0) {
          push(params, token, true);
        } else if (mustUnescape) {
          push(params, paramName, token.replace(/\\/g, ""));
        } else {
          push(params, paramName, token);
        }
        push(offers, extensionName, params);
      }
      return offers;
    }
    function format(extensions) {
      return Object.keys(extensions).map((extension2) => {
        let configurations = extensions[extension2];
        if (!Array.isArray(configurations)) configurations = [configurations];
        return configurations.map((params) => {
          return [extension2].concat(
            Object.keys(params).map((k) => {
              let values = params[k];
              if (!Array.isArray(values)) values = [values];
              return values.map((v) => v === true ? k : `${k}=${v}`).join("; ");
            })
          ).join("; ");
        }).join(", ");
      }).join(", ");
    }
    module2.exports = { format, parse: parse2 };
  }
});

// node_modules/.pnpm/ws@8.23.1/node_modules/ws/lib/websocket.js
var require_websocket = __commonJS({
  "node_modules/.pnpm/ws@8.23.1/node_modules/ws/lib/websocket.js"(exports2, module2) {
    "use strict";
    var EventEmitter = require("events");
    var https3 = require("https");
    var http3 = require("http");
    var net = require("net");
    var querystring = require("querystring");
    var tls = require("tls");
    var { randomBytes: randomBytes3, createHash: createHash2 } = require("crypto");
    var { Duplex, Readable } = require("stream");
    var { URL: URL2 } = require("url");
    var PerMessageDeflate2 = require_permessage_deflate();
    var Receiver2 = require_receiver();
    var Sender2 = require_sender();
    var { isBlob } = require_validation();
    var {
      BINARY_TYPES,
      CLOSE_TIMEOUT,
      EMPTY_BUFFER,
      GUID,
      kForOnEventAttribute,
      kListener,
      kStatusCode,
      kWebSocket,
      NOOP
    } = require_constants();
    var {
      EventTarget: { addEventListener, removeEventListener }
    } = require_event_target();
    var { format, parse: parse2 } = require_extension();
    var { toBuffer } = require_buffer_util();
    var kAborted = Symbol("kAborted");
    var protocolVersions = [8, 13];
    var readyStates = ["CONNECTING", "OPEN", "CLOSING", "CLOSED"];
    var subprotocolRegex = /^[!#$%&'*+\-.0-9A-Z^_`|a-z~]+$/;
    var WebSocket2 = class _WebSocket extends EventEmitter {
      /**
       * Create a new `WebSocket`.
       *
       * @param {(String|URL)} address The URL to which to connect
       * @param {(String|String[])} [protocols] The subprotocols
       * @param {Object} [options] Connection options
       */
      constructor(address, protocols, options) {
        super();
        this._binaryType = BINARY_TYPES[0];
        this._closeCode = 1006;
        this._closeFrameReceived = false;
        this._closeFrameSent = false;
        this._closeMessage = EMPTY_BUFFER;
        this._closeTimer = null;
        this._errorEmitted = false;
        this._extensions = {};
        this._paused = false;
        this._protocol = "";
        this._readyState = _WebSocket.CONNECTING;
        this._receiver = null;
        this._sender = null;
        this._socket = null;
        if (address !== null) {
          this._bufferedAmount = 0;
          this._isServer = false;
          this._redirects = 0;
          if (protocols === void 0) {
            if (!options || options.protocols === void 0) {
              protocols = [];
            } else if (Array.isArray(options.protocols)) {
              protocols = options.protocols;
            } else {
              protocols = [options.protocols];
            }
          } else if (!Array.isArray(protocols)) {
            if (typeof protocols === "object" && protocols !== null) {
              options = protocols;
              if (options.protocols === void 0) {
                protocols = [];
              } else if (Array.isArray(options.protocols)) {
                protocols = options.protocols;
              } else {
                protocols = [options.protocols];
              }
            } else {
              protocols = [protocols];
            }
          }
          options = initAsClient(this, address, protocols, options);
        } else {
          this._isServer = true;
        }
        if (options.autoPong) {
          this._autoPong = true;
          this._autoPongComplete = () => autoPongComplete(this);
          this._pendingAutoPongs = 0;
          this._maxPendingAutoPongs = options.maxPendingAutoPongs | 0;
        }
        this._closeTimeout = options.closeTimeout;
      }
      /**
       * For historical reasons, the custom "nodebuffer" type is used by the default
       * instead of "blob".
       *
       * @type {String}
       */
      get binaryType() {
        return this._binaryType;
      }
      set binaryType(type) {
        if (!BINARY_TYPES.includes(type)) return;
        this._binaryType = type;
        if (this._receiver) this._receiver._binaryType = type;
      }
      /**
       * @type {Number}
       */
      get bufferedAmount() {
        if (!this._socket) return this._bufferedAmount;
        return this._socket._writableState.length + this._sender._bufferedBytes;
      }
      /**
       * @type {String}
       */
      get extensions() {
        return Object.keys(this._extensions).join();
      }
      /**
       * @type {Boolean}
       */
      get isPaused() {
        return this._paused;
      }
      /**
       * @type {Function}
       */
      /* istanbul ignore next */
      get onclose() {
        return null;
      }
      /**
       * @type {Function}
       */
      /* istanbul ignore next */
      get onerror() {
        return null;
      }
      /**
       * @type {Function}
       */
      /* istanbul ignore next */
      get onopen() {
        return null;
      }
      /**
       * @type {Function}
       */
      /* istanbul ignore next */
      get onmessage() {
        return null;
      }
      /**
       * @type {String}
       */
      get protocol() {
        return this._protocol;
      }
      /**
       * @type {Number}
       */
      get readyState() {
        return this._readyState;
      }
      /**
       * @type {String}
       */
      get url() {
        return this._url;
      }
      /**
       * Set up the socket and the internal resources.
       *
       * @param {Duplex} socket The network socket between the server and client
       * @param {Buffer} head The first packet of the upgraded stream
       * @param {Object} options Options object
       * @param {Boolean} [options.allowSynchronousEvents=false] Specifies whether
       *     any of the `'message'`, `'ping'`, and `'pong'` events can be emitted
       *     multiple times in the same tick
       * @param {Function} [options.generateMask] The function used to generate the
       *     masking key
       * @param {Number} [options.maxBufferedChunks=0] The maximum number of
       *     buffered data chunks
       * @param {Number} [options.maxFragments=0] The maximum number of message
       *     fragments
       * @param {Number} [options.maxPayload=0] The maximum allowed message size
       * @param {Boolean} [options.skipUTF8Validation=false] Specifies whether or
       *     not to skip UTF-8 validation for text and close messages
       * @private
       */
      setSocket(socket, head, options) {
        const receiver = new Receiver2({
          allowSynchronousEvents: options.allowSynchronousEvents,
          binaryType: this.binaryType,
          extensions: this._extensions,
          isServer: this._isServer,
          maxBufferedChunks: options.maxBufferedChunks,
          maxFragments: options.maxFragments,
          maxPayload: options.maxPayload,
          skipUTF8Validation: options.skipUTF8Validation
        });
        const sender = new Sender2(socket, this._extensions, options.generateMask);
        this._receiver = receiver;
        this._sender = sender;
        this._socket = socket;
        receiver[kWebSocket] = this;
        sender[kWebSocket] = this;
        socket[kWebSocket] = this;
        receiver.on("conclude", receiverOnConclude);
        receiver.on("drain", receiverOnDrain);
        receiver.on("error", receiverOnError);
        receiver.on("message", receiverOnMessage);
        receiver.on("ping", receiverOnPing);
        receiver.on("pong", receiverOnPong);
        sender.onerror = senderOnError;
        if (socket.setTimeout) socket.setTimeout(0);
        if (socket.setNoDelay) socket.setNoDelay();
        if (head.length > 0) socket.unshift(head);
        socket.on("close", socketOnClose);
        socket.on("data", socketOnData);
        socket.on("end", socketOnEnd);
        socket.on("error", socketOnError);
        this._readyState = _WebSocket.OPEN;
        this.emit("open");
      }
      /**
       * Emit the `'close'` event.
       *
       * @private
       */
      emitClose() {
        if (!this._socket) {
          this._readyState = _WebSocket.CLOSED;
          this.emit("close", this._closeCode, this._closeMessage);
          return;
        }
        if (this._extensions[PerMessageDeflate2.extensionName]) {
          this._extensions[PerMessageDeflate2.extensionName].cleanup();
        }
        this._receiver.removeAllListeners();
        this._readyState = _WebSocket.CLOSED;
        this.emit("close", this._closeCode, this._closeMessage);
      }
      /**
       * Start a closing handshake.
       *
       *          +----------+   +-----------+   +----------+
       *     - - -|ws.close()|-->|close frame|-->|ws.close()|- - -
       *    |     +----------+   +-----------+   +----------+     |
       *          +----------+   +-----------+         |
       * CLOSING  |ws.close()|<--|close frame|<--+-----+       CLOSING
       *          +----------+   +-----------+   |
       *    |           |                        |   +---+        |
       *                +------------------------+-->|fin| - - - -
       *    |         +---+                      |   +---+
       *     - - - - -|fin|<---------------------+
       *              +---+
       *
       * @param {Number} [code] Status code explaining why the connection is closing
       * @param {(String|Buffer)} [data] The reason why the connection is
       *     closing
       * @public
       */
      close(code, data) {
        if (this.readyState === _WebSocket.CLOSED) return;
        if (this.readyState === _WebSocket.CONNECTING) {
          const msg = "WebSocket was closed before the connection was established";
          abortHandshake(this, this._req, msg);
          return;
        }
        if (this.readyState === _WebSocket.CLOSING) {
          if (this._closeFrameSent && (this._closeFrameReceived || this._receiver._writableState.errorEmitted)) {
            this._socket.end();
          }
          return;
        }
        this._sender.close(code, data, !this._isServer, (err) => {
          if (err) return;
          this._closeFrameSent = true;
          if (this._closeFrameReceived || this._receiver._writableState.errorEmitted) {
            this._socket.end();
          }
        });
        this._readyState = _WebSocket.CLOSING;
        setCloseTimer(this);
      }
      /**
       * Pause the socket.
       *
       * @public
       */
      pause() {
        if (this.readyState === _WebSocket.CONNECTING || this.readyState === _WebSocket.CLOSED) {
          return;
        }
        this._paused = true;
        this._socket.pause();
      }
      /**
       * Send a ping.
       *
       * @param {*} [data] The data to send
       * @param {Boolean} [mask] Indicates whether or not to mask `data`
       * @param {Function} [cb] Callback which is executed when the ping is sent
       * @public
       */
      ping(data, mask2, cb) {
        if (this.readyState === _WebSocket.CONNECTING) {
          throw new Error("WebSocket is not open: readyState 0 (CONNECTING)");
        }
        if (typeof data === "function") {
          cb = data;
          data = mask2 = void 0;
        } else if (typeof mask2 === "function") {
          cb = mask2;
          mask2 = void 0;
        }
        if (typeof data === "number") data = data.toString();
        if (this.readyState !== _WebSocket.OPEN) {
          sendAfterClose(this, data, cb);
          return;
        }
        if (mask2 === void 0) mask2 = !this._isServer;
        this._sender.ping(data || EMPTY_BUFFER, mask2, cb);
      }
      /**
       * Send a pong.
       *
       * @param {*} [data] The data to send
       * @param {Boolean} [mask] Indicates whether or not to mask `data`
       * @param {Function} [cb] Callback which is executed when the pong is sent
       * @public
       */
      pong(data, mask2, cb) {
        if (this.readyState === _WebSocket.CONNECTING) {
          throw new Error("WebSocket is not open: readyState 0 (CONNECTING)");
        }
        if (typeof data === "function") {
          cb = data;
          data = mask2 = void 0;
        } else if (typeof mask2 === "function") {
          cb = mask2;
          mask2 = void 0;
        }
        if (typeof data === "number") data = data.toString();
        if (this.readyState !== _WebSocket.OPEN) {
          sendAfterClose(this, data, cb);
          return;
        }
        if (mask2 === void 0) mask2 = !this._isServer;
        this._sender.pong(data || EMPTY_BUFFER, mask2, cb);
      }
      /**
       * Resume the socket.
       *
       * @public
       */
      resume() {
        if (this.readyState === _WebSocket.CONNECTING || this.readyState === _WebSocket.CLOSED) {
          return;
        }
        this._paused = false;
        if (!this._receiver._writableState.needDrain) this._socket.resume();
      }
      /**
       * Send a data message.
       *
       * @param {*} data The message to send
       * @param {Object} [options] Options object
       * @param {Boolean} [options.binary] Specifies whether `data` is binary or
       *     text
       * @param {Boolean} [options.compress] Specifies whether or not to compress
       *     `data`
       * @param {Boolean} [options.fin=true] Specifies whether the fragment is the
       *     last one
       * @param {Boolean} [options.mask] Specifies whether or not to mask `data`
       * @param {Function} [cb] Callback which is executed when data is written out
       * @public
       */
      send(data, options, cb) {
        if (this.readyState === _WebSocket.CONNECTING) {
          throw new Error("WebSocket is not open: readyState 0 (CONNECTING)");
        }
        if (typeof options === "function") {
          cb = options;
          options = {};
        }
        if (typeof data === "number") data = data.toString();
        if (this.readyState !== _WebSocket.OPEN) {
          sendAfterClose(this, data, cb);
          return;
        }
        const opts = {
          binary: typeof data !== "string",
          mask: !this._isServer,
          compress: true,
          fin: true,
          ...options
        };
        if (!this._extensions[PerMessageDeflate2.extensionName]) {
          opts.compress = false;
        }
        this._sender.send(data || EMPTY_BUFFER, opts, cb);
      }
      /**
       * Forcibly close the connection.
       *
       * @public
       */
      terminate() {
        if (this.readyState === _WebSocket.CLOSED) return;
        if (this.readyState === _WebSocket.CONNECTING) {
          const msg = "WebSocket was closed before the connection was established";
          abortHandshake(this, this._req, msg);
          return;
        }
        if (this._socket) {
          this._readyState = _WebSocket.CLOSING;
          this._socket.destroy();
        }
      }
    };
    Object.defineProperty(WebSocket2, "CONNECTING", {
      enumerable: true,
      value: readyStates.indexOf("CONNECTING")
    });
    Object.defineProperty(WebSocket2.prototype, "CONNECTING", {
      enumerable: true,
      value: readyStates.indexOf("CONNECTING")
    });
    Object.defineProperty(WebSocket2, "OPEN", {
      enumerable: true,
      value: readyStates.indexOf("OPEN")
    });
    Object.defineProperty(WebSocket2.prototype, "OPEN", {
      enumerable: true,
      value: readyStates.indexOf("OPEN")
    });
    Object.defineProperty(WebSocket2, "CLOSING", {
      enumerable: true,
      value: readyStates.indexOf("CLOSING")
    });
    Object.defineProperty(WebSocket2.prototype, "CLOSING", {
      enumerable: true,
      value: readyStates.indexOf("CLOSING")
    });
    Object.defineProperty(WebSocket2, "CLOSED", {
      enumerable: true,
      value: readyStates.indexOf("CLOSED")
    });
    Object.defineProperty(WebSocket2.prototype, "CLOSED", {
      enumerable: true,
      value: readyStates.indexOf("CLOSED")
    });
    [
      "binaryType",
      "bufferedAmount",
      "extensions",
      "isPaused",
      "protocol",
      "readyState",
      "url"
    ].forEach((property) => {
      Object.defineProperty(WebSocket2.prototype, property, { enumerable: true });
    });
    ["open", "error", "close", "message"].forEach((method) => {
      Object.defineProperty(WebSocket2.prototype, `on${method}`, {
        enumerable: true,
        get() {
          for (const listener of this.listeners(method)) {
            if (listener[kForOnEventAttribute]) return listener[kListener];
          }
          return null;
        },
        set(handler) {
          for (const listener of this.listeners(method)) {
            if (listener[kForOnEventAttribute]) {
              this.removeListener(method, listener);
              break;
            }
          }
          if (typeof handler !== "function") return;
          this.addEventListener(method, handler, {
            [kForOnEventAttribute]: true
          });
        }
      });
    });
    WebSocket2.prototype.addEventListener = addEventListener;
    WebSocket2.prototype.removeEventListener = removeEventListener;
    module2.exports = WebSocket2;
    function initAsClient(websocket, address, protocols, options) {
      const opts = {
        allowSynchronousEvents: true,
        autoPong: true,
        closeTimeout: CLOSE_TIMEOUT,
        protocolVersion: protocolVersions[1],
        maxBufferedChunks: 256 * 1024,
        maxFragments: 16 * 1024,
        maxPayload: 100 * 1024 * 1024,
        maxPendingAutoPongs: 60,
        skipUTF8Validation: false,
        perMessageDeflate: true,
        followRedirects: false,
        maxRedirects: 10,
        ...options,
        socketPath: void 0,
        hostname: void 0,
        protocol: void 0,
        protocols: void 0,
        timeout: void 0,
        method: "GET",
        host: void 0,
        path: void 0,
        port: void 0
      };
      if (!protocolVersions.includes(opts.protocolVersion)) {
        throw new RangeError(
          `Unsupported protocol version: ${opts.protocolVersion} (supported versions: ${protocolVersions.join(", ")})`
        );
      }
      let parsedUrl;
      if (address instanceof URL2) {
        parsedUrl = address;
      } else {
        try {
          parsedUrl = new URL2(address);
        } catch {
          throw new SyntaxError(`Invalid URL: ${address}`);
        }
      }
      if (parsedUrl.protocol === "http:" || parsedUrl.protocol === "https:") {
        parsedUrl = new URL2(parsedUrl);
        parsedUrl.protocol = parsedUrl.protocol === "http:" ? "ws:" : "wss:";
      }
      websocket._url = parsedUrl.href;
      const isSecure = parsedUrl.protocol === "wss:";
      const isIpcUrl = parsedUrl.protocol === "ws+unix:";
      let invalidUrlMessage;
      if (parsedUrl.protocol !== "ws:" && !isSecure && !isIpcUrl) {
        invalidUrlMessage = `The URL's protocol must be one of "ws:", "wss:", "http:", "https:", or "ws+unix:"`;
      } else if (isIpcUrl && !parsedUrl.pathname) {
        invalidUrlMessage = "The URL's pathname is empty";
      } else if (parsedUrl.hash) {
        invalidUrlMessage = "The URL contains a fragment identifier";
      }
      if (invalidUrlMessage) {
        const err = new SyntaxError(invalidUrlMessage);
        if (websocket._redirects === 0) {
          throw err;
        } else {
          emitErrorAndClose(websocket, err);
          return;
        }
      }
      const defaultPort = isSecure ? 443 : 80;
      const key = randomBytes3(16).toString("base64");
      const request = isSecure ? https3.request : http3.request;
      const protocolSet = /* @__PURE__ */ new Set();
      let perMessageDeflate;
      opts.createConnection = opts.createConnection || (isSecure ? tlsConnect : netConnect);
      opts.defaultPort = opts.defaultPort || defaultPort;
      opts.port = parsedUrl.port || defaultPort;
      opts.host = parsedUrl.hostname.startsWith("[") ? parsedUrl.hostname.slice(1, -1) : parsedUrl.hostname;
      opts.headers = {
        ...opts.headers,
        "Sec-WebSocket-Version": opts.protocolVersion,
        "Sec-WebSocket-Key": key,
        Connection: "Upgrade",
        Upgrade: "websocket"
      };
      opts.path = parsedUrl.pathname + parsedUrl.search;
      opts.timeout = opts.handshakeTimeout;
      if (opts.perMessageDeflate) {
        perMessageDeflate = new PerMessageDeflate2({
          ...opts.perMessageDeflate,
          isServer: false,
          maxPayload: opts.maxPayload
        });
        opts.headers["Sec-WebSocket-Extensions"] = format({
          [PerMessageDeflate2.extensionName]: perMessageDeflate.offer()
        });
      }
      if (protocols.length) {
        for (const protocol of protocols) {
          if (typeof protocol !== "string" || !subprotocolRegex.test(protocol) || protocolSet.has(protocol)) {
            throw new SyntaxError(
              "An invalid or duplicated subprotocol was specified"
            );
          }
          protocolSet.add(protocol);
        }
        opts.headers["Sec-WebSocket-Protocol"] = protocols.join(",");
      }
      if (opts.origin) {
        if (opts.protocolVersion < 13) {
          opts.headers["Sec-WebSocket-Origin"] = opts.origin;
        } else {
          opts.headers.Origin = opts.origin;
        }
      }
      if (parsedUrl.username || parsedUrl.password) {
        const username = querystring.unescape(parsedUrl.username);
        const password = querystring.unescape(parsedUrl.password);
        opts.auth = `${username}:${password}`;
      }
      if (isIpcUrl) {
        const i = opts.path.indexOf(":");
        if (i === -1) {
          opts.socketPath = opts.path;
          opts.path = "";
        } else {
          opts.socketPath = opts.path.slice(0, i);
          opts.path = opts.path.slice(i + 1);
        }
      }
      let req;
      if (opts.followRedirects) {
        if (websocket._redirects === 0) {
          websocket._originalIpc = isIpcUrl;
          websocket._originalSecure = isSecure;
          websocket._originalHostOrSocketPath = isIpcUrl ? opts.socketPath : parsedUrl.host;
          const headers = options && options.headers;
          options = { ...options, headers: {} };
          if (headers) {
            for (const [key2, value] of Object.entries(headers)) {
              options.headers[key2.toLowerCase()] = value;
            }
          }
        } else if (websocket.listenerCount("redirect") === 0) {
          const isSameHost = isIpcUrl ? websocket._originalIpc ? opts.socketPath === websocket._originalHostOrSocketPath : false : websocket._originalIpc ? false : parsedUrl.host === websocket._originalHostOrSocketPath;
          if (!isSameHost || websocket._originalSecure && !isSecure) {
            delete opts.headers.authorization;
            delete opts.headers.cookie;
            if (!isSameHost) delete opts.headers.host;
            opts.auth = void 0;
          }
        }
        if (opts.auth && !options.headers.authorization) {
          options.headers.authorization = "Basic " + Buffer.from(opts.auth).toString("base64");
        }
        try {
          req = websocket._req = request(opts);
        } catch (err) {
          if (websocket._redirects === 0) throw err;
          emitErrorAndClose(websocket, err);
          return;
        }
        if (websocket._redirects) {
          websocket.emit("redirect", websocket.url, req);
        }
      } else {
        req = websocket._req = request(opts);
      }
      if (opts.timeout) {
        req.on("timeout", () => {
          abortHandshake(websocket, req, "Opening handshake has timed out");
        });
      }
      req.on("error", (err) => {
        if (req === null || req[kAborted]) return;
        req = websocket._req = null;
        emitErrorAndClose(websocket, err);
      });
      req.on("response", (res) => {
        const location = res.headers.location;
        const statusCode = res.statusCode;
        if (location && opts.followRedirects && statusCode >= 300 && statusCode < 400) {
          if (++websocket._redirects > opts.maxRedirects) {
            abortHandshake(websocket, req, "Maximum redirects exceeded");
            return;
          }
          req.abort();
          let addr;
          try {
            addr = new URL2(location, address);
          } catch (e) {
            const err = new SyntaxError(`Invalid URL: ${location}`);
            emitErrorAndClose(websocket, err);
            return;
          }
          initAsClient(websocket, addr, protocols, options);
        } else if (!websocket.emit("unexpected-response", req, res)) {
          abortHandshake(
            websocket,
            req,
            `Unexpected server response: ${res.statusCode}`
          );
        }
      });
      req.on("upgrade", (res, socket, head) => {
        websocket.emit("upgrade", res);
        if (websocket.readyState !== WebSocket2.CONNECTING) return;
        req = websocket._req = null;
        const upgrade = res.headers.upgrade;
        if (upgrade === void 0 || upgrade.toLowerCase() !== "websocket") {
          abortHandshake(websocket, socket, "Invalid Upgrade header");
          return;
        }
        const digest = createHash2("sha1").update(key + GUID).digest("base64");
        if (res.headers["sec-websocket-accept"] !== digest) {
          abortHandshake(websocket, socket, "Invalid Sec-WebSocket-Accept header");
          return;
        }
        const serverProt = res.headers["sec-websocket-protocol"];
        let protError;
        if (serverProt !== void 0) {
          if (!protocolSet.size) {
            protError = "Server sent a subprotocol but none was requested";
          } else if (!protocolSet.has(serverProt)) {
            protError = "Server sent an invalid subprotocol";
          }
        } else if (protocolSet.size) {
          protError = "Server sent no subprotocol";
        }
        if (protError) {
          abortHandshake(websocket, socket, protError);
          return;
        }
        if (serverProt) websocket._protocol = serverProt;
        const secWebSocketExtensions = res.headers["sec-websocket-extensions"];
        if (secWebSocketExtensions !== void 0) {
          if (!perMessageDeflate) {
            const message = "Server sent a Sec-WebSocket-Extensions header but no extension was requested";
            abortHandshake(websocket, socket, message);
            return;
          }
          let extensions;
          try {
            extensions = parse2(secWebSocketExtensions);
          } catch (err) {
            const message = "Invalid Sec-WebSocket-Extensions header";
            abortHandshake(websocket, socket, message);
            return;
          }
          const extensionNames = Object.keys(extensions);
          if (extensionNames.length !== 1 || extensionNames[0] !== PerMessageDeflate2.extensionName) {
            const message = "Server indicated an extension that was not requested";
            abortHandshake(websocket, socket, message);
            return;
          }
          try {
            perMessageDeflate.accept(extensions[PerMessageDeflate2.extensionName]);
          } catch (err) {
            const message = "Invalid Sec-WebSocket-Extensions header";
            abortHandshake(websocket, socket, message);
            return;
          }
          websocket._extensions[PerMessageDeflate2.extensionName] = perMessageDeflate;
        }
        websocket.setSocket(socket, head, {
          allowSynchronousEvents: opts.allowSynchronousEvents,
          generateMask: opts.generateMask,
          maxBufferedChunks: opts.maxBufferedChunks,
          maxFragments: opts.maxFragments,
          maxPayload: opts.maxPayload,
          skipUTF8Validation: opts.skipUTF8Validation
        });
      });
      if (opts.finishRequest) {
        opts.finishRequest(req, websocket);
      } else {
        req.end();
      }
      return opts;
    }
    function emitErrorAndClose(websocket, err) {
      websocket._readyState = WebSocket2.CLOSING;
      websocket._errorEmitted = true;
      websocket.emit("error", err);
      websocket.emitClose();
    }
    function netConnect(options) {
      options.path = options.socketPath;
      return net.connect(options);
    }
    function tlsConnect(options) {
      options.path = void 0;
      if (!options.servername && options.servername !== "") {
        options.servername = net.isIP(options.host) ? "" : options.host;
      }
      return tls.connect(options);
    }
    function abortHandshake(websocket, stream, message) {
      websocket._readyState = WebSocket2.CLOSING;
      const err = new Error(message);
      Error.captureStackTrace(err, abortHandshake);
      if (stream.setHeader) {
        stream[kAborted] = true;
        stream.abort();
        if (stream.socket && !stream.socket.destroyed) {
          stream.socket.destroy();
        }
        process.nextTick(emitErrorAndClose, websocket, err);
      } else {
        stream.destroy(err);
        stream.once("error", websocket.emit.bind(websocket, "error"));
        stream.once("close", websocket.emitClose.bind(websocket));
      }
    }
    function sendAfterClose(websocket, data, cb) {
      if (data) {
        const length = isBlob(data) ? data.size : toBuffer(data).length;
        if (websocket._socket) websocket._sender._bufferedBytes += length;
        else websocket._bufferedAmount += length;
      }
      if (cb) {
        const err = new Error(
          `WebSocket is not open: readyState ${websocket.readyState} (${readyStates[websocket.readyState]})`
        );
        process.nextTick(cb, err);
      }
    }
    function receiverOnConclude(code, reason) {
      const websocket = this[kWebSocket];
      websocket._closeFrameReceived = true;
      websocket._closeCode = code;
      if (reason.length === 0) {
        websocket._closeMessage = EMPTY_BUFFER;
      } else {
        websocket._closeMessage = Buffer.allocUnsafeSlow(reason.length);
        websocket._closeMessage.set(reason);
      }
      if (websocket._socket[kWebSocket] === void 0) return;
      websocket._socket.removeListener("data", socketOnData);
      process.nextTick(resume, websocket._socket);
      if (code === 1005) websocket.close();
      else websocket.close(code, reason);
    }
    function receiverOnDrain() {
      const websocket = this[kWebSocket];
      if (!websocket.isPaused) websocket._socket.resume();
    }
    function receiverOnError(err) {
      const websocket = this[kWebSocket];
      if (websocket._socket[kWebSocket] !== void 0) {
        websocket._socket.removeListener("data", socketOnData);
        process.nextTick(resume, websocket._socket);
        websocket.close(err[kStatusCode]);
      }
      if (!websocket._errorEmitted) {
        websocket._errorEmitted = true;
        websocket.emit("error", err);
      }
    }
    function receiverOnFinish() {
      this[kWebSocket].emitClose();
    }
    function receiverOnMessage(data, isBinary) {
      this[kWebSocket].emit("message", data, isBinary);
    }
    function receiverOnPing(data) {
      const websocket = this[kWebSocket];
      if (websocket._autoPong && websocket.readyState === WebSocket2.OPEN) {
        if (websocket._maxPendingAutoPongs > 0 && websocket._pendingAutoPongs >= websocket._maxPendingAutoPongs) {
          websocket.terminate();
        } else {
          websocket._pendingAutoPongs++;
          websocket.pong(data, !this._isServer, websocket._autoPongComplete);
        }
      }
      websocket.emit("ping", data);
    }
    function autoPongComplete(websocket) {
      websocket._pendingAutoPongs--;
    }
    function receiverOnPong(data) {
      this[kWebSocket].emit("pong", data);
    }
    function resume(stream) {
      stream.resume();
    }
    function senderOnError(err) {
      const websocket = this[kWebSocket];
      if (websocket.readyState === WebSocket2.CLOSED) return;
      if (websocket.readyState === WebSocket2.OPEN) {
        websocket._readyState = WebSocket2.CLOSING;
        setCloseTimer(websocket);
      }
      this._socket.end();
      if (!websocket._errorEmitted) {
        websocket._errorEmitted = true;
        websocket.emit("error", err);
      }
    }
    function setCloseTimer(websocket) {
      websocket._closeTimer = setTimeout(
        websocket._socket.destroy.bind(websocket._socket),
        websocket._closeTimeout
      );
    }
    function socketOnClose() {
      const websocket = this[kWebSocket];
      this.removeListener("close", socketOnClose);
      this.removeListener("data", socketOnData);
      this.removeListener("end", socketOnEnd);
      websocket._readyState = WebSocket2.CLOSING;
      if (!this._readableState.endEmitted && !websocket._closeFrameReceived && !websocket._receiver._writableState.errorEmitted && this._readableState.length !== 0) {
        const chunk = this.read(this._readableState.length);
        websocket._receiver.write(chunk);
      }
      websocket._receiver.end();
      this[kWebSocket] = void 0;
      clearTimeout(websocket._closeTimer);
      if (websocket._receiver._writableState.finished || websocket._receiver._writableState.errorEmitted) {
        websocket.emitClose();
      } else {
        websocket._receiver.on("error", receiverOnFinish);
        websocket._receiver.on("finish", receiverOnFinish);
      }
    }
    function socketOnData(chunk) {
      if (!this[kWebSocket]._receiver.write(chunk)) {
        this.pause();
      }
    }
    function socketOnEnd() {
      const websocket = this[kWebSocket];
      websocket._readyState = WebSocket2.CLOSING;
      websocket._receiver.end();
      this.end();
    }
    function socketOnError() {
      const websocket = this[kWebSocket];
      this.removeListener("error", socketOnError);
      this.on("error", NOOP);
      if (websocket) {
        websocket._readyState = WebSocket2.CLOSING;
        this.destroy();
      }
    }
  }
});

// node_modules/.pnpm/ws@8.23.1/node_modules/ws/lib/stream.js
var require_stream = __commonJS({
  "node_modules/.pnpm/ws@8.23.1/node_modules/ws/lib/stream.js"(exports2, module2) {
    "use strict";
    var WebSocket2 = require_websocket();
    var { Duplex } = require("stream");
    function emitClose(stream) {
      stream.emit("close");
    }
    function duplexOnEnd() {
      if (!this.destroyed && this._writableState.finished) {
        this.destroy();
      }
    }
    function duplexOnError(err) {
      this.removeListener("error", duplexOnError);
      this.destroy();
      if (this.listenerCount("error") === 0) {
        this.emit("error", err);
      }
    }
    function createWebSocketStream2(ws, options) {
      let terminateOnDestroy = true;
      const duplex = new Duplex({
        ...options,
        autoDestroy: false,
        emitClose: false,
        objectMode: false,
        writableObjectMode: false
      });
      ws.on("message", function message(msg, isBinary) {
        const data = !isBinary && duplex._readableState.objectMode ? msg.toString() : msg;
        if (!duplex.push(data)) ws.pause();
      });
      ws.once("error", function error(err) {
        if (duplex.destroyed) return;
        terminateOnDestroy = false;
        duplex.destroy(err);
      });
      ws.once("close", function close() {
        if (duplex.destroyed) return;
        duplex.push(null);
      });
      duplex._destroy = function(err, callback) {
        if (ws.readyState === ws.CLOSED) {
          callback(err);
          process.nextTick(emitClose, duplex);
          return;
        }
        let called = false;
        ws.once("error", function error(err2) {
          called = true;
          callback(err2);
        });
        ws.once("close", function close() {
          if (!called) callback(err);
          process.nextTick(emitClose, duplex);
        });
        if (terminateOnDestroy) ws.terminate();
      };
      duplex._final = function(callback) {
        if (ws.readyState === ws.CONNECTING) {
          ws.once("open", function open() {
            duplex._final(callback);
          });
          return;
        }
        if (ws._socket === null) return;
        if (ws._socket._writableState.finished) {
          callback();
          if (duplex._readableState.endEmitted) duplex.destroy();
        } else {
          ws._socket.once("finish", function finish() {
            callback();
          });
          ws.close();
        }
      };
      duplex._read = function() {
        if (ws.isPaused) ws.resume();
      };
      duplex._write = function(chunk, encoding, callback) {
        if (ws.readyState === ws.CONNECTING) {
          ws.once("open", function open() {
            duplex._write(chunk, encoding, callback);
          });
          return;
        }
        ws.send(chunk, callback);
      };
      duplex.on("end", duplexOnEnd);
      duplex.on("error", duplexOnError);
      return duplex;
    }
    module2.exports = createWebSocketStream2;
  }
});

// node_modules/.pnpm/ws@8.23.1/node_modules/ws/lib/subprotocol.js
var require_subprotocol = __commonJS({
  "node_modules/.pnpm/ws@8.23.1/node_modules/ws/lib/subprotocol.js"(exports2, module2) {
    "use strict";
    var { tokenChars } = require_validation();
    function parse2(header) {
      const protocols = /* @__PURE__ */ new Set();
      let start = -1;
      let end = -1;
      let i = 0;
      for (i; i < header.length; i++) {
        const code = header.charCodeAt(i);
        if (end === -1 && tokenChars[code] === 1) {
          if (start === -1) start = i;
        } else if (i !== 0 && (code === 32 || code === 9)) {
          if (end === -1 && start !== -1) end = i;
        } else if (code === 44) {
          if (start === -1) {
            throw new SyntaxError(`Unexpected character at index ${i}`);
          }
          if (end === -1) end = i;
          const protocol2 = header.slice(start, end);
          if (protocols.has(protocol2)) {
            throw new SyntaxError(`The "${protocol2}" subprotocol is duplicated`);
          }
          protocols.add(protocol2);
          start = end = -1;
        } else {
          throw new SyntaxError(`Unexpected character at index ${i}`);
        }
      }
      if (start === -1 || end !== -1) {
        throw new SyntaxError("Unexpected end of input");
      }
      const protocol = header.slice(start, i);
      if (protocols.has(protocol)) {
        throw new SyntaxError(`The "${protocol}" subprotocol is duplicated`);
      }
      protocols.add(protocol);
      return protocols;
    }
    module2.exports = { parse: parse2 };
  }
});

// node_modules/.pnpm/ws@8.23.1/node_modules/ws/lib/websocket-server.js
var require_websocket_server = __commonJS({
  "node_modules/.pnpm/ws@8.23.1/node_modules/ws/lib/websocket-server.js"(exports2, module2) {
    "use strict";
    var EventEmitter = require("events");
    var http3 = require("http");
    var { Duplex } = require("stream");
    var { createHash: createHash2 } = require("crypto");
    var extension2 = require_extension();
    var PerMessageDeflate2 = require_permessage_deflate();
    var subprotocol2 = require_subprotocol();
    var WebSocket2 = require_websocket();
    var { CLOSE_TIMEOUT, GUID, kWebSocket } = require_constants();
    var keyRegex = /^[+/0-9A-Za-z]{22}==$/;
    var RUNNING = 0;
    var CLOSING = 1;
    var CLOSED = 2;
    var WebSocketServer2 = class extends EventEmitter {
      /**
       * Create a `WebSocketServer` instance.
       *
       * @param {Object} options Configuration options
       * @param {Boolean} [options.allowSynchronousEvents=true] Specifies whether
       *     any of the `'message'`, `'ping'`, and `'pong'` events can be emitted
       *     multiple times in the same tick
       * @param {Boolean} [options.autoPong=true] Specifies whether or not to
       *     automatically send a pong in response to a ping
       * @param {Number} [options.backlog=511] The maximum length of the queue of
       *     pending connections
       * @param {Boolean} [options.clientTracking=true] Specifies whether or not to
       *     track clients
       * @param {Number} [options.closeTimeout=30000] Duration in milliseconds to
       *     wait for the closing handshake to finish after `websocket.close()` is
       *     called
       * @param {Function} [options.handleProtocols] A hook to handle protocols
       * @param {String} [options.host] The hostname where to bind the server
       * @param {Number} [options.maxBufferedChunks=262144] The maximum number of
       *     buffered data chunks
       * @param {Number} [options.maxFragments=16384] The maximum number of message
       *     fragments
       * @param {Number} [options.maxPayload=104857600] The maximum allowed message
       *     size
       * @param {Number} [options.maxPendingAutoPongs=60] The maximum number of
       *     pending automatic pongs
       * @param {Boolean} [options.noServer=false] Enable no server mode
       * @param {String} [options.path] Accept only connections matching this path
       * @param {(Boolean|Object)} [options.perMessageDeflate=false] Enable/disable
       *     permessage-deflate
       * @param {Number} [options.port] The port where to bind the server
       * @param {(http.Server|https.Server)} [options.server] A pre-created HTTP/S
       *     server to use
       * @param {Boolean} [options.skipUTF8Validation=false] Specifies whether or
       *     not to skip UTF-8 validation for text and close messages
       * @param {Function} [options.verifyClient] A hook to reject connections
       * @param {Function} [options.WebSocket=WebSocket] Specifies the `WebSocket`
       *     class to use. It must be the `WebSocket` class or class that extends it
       * @param {Function} [callback] A listener for the `listening` event
       */
      constructor(options, callback) {
        super();
        options = {
          allowSynchronousEvents: true,
          autoPong: true,
          maxBufferedChunks: 256 * 1024,
          maxFragments: 16 * 1024,
          maxPayload: 100 * 1024 * 1024,
          maxPendingAutoPongs: 60,
          skipUTF8Validation: false,
          perMessageDeflate: false,
          handleProtocols: null,
          clientTracking: true,
          closeTimeout: CLOSE_TIMEOUT,
          verifyClient: null,
          noServer: false,
          backlog: null,
          // use default (511 as implemented in net.js)
          server: null,
          host: null,
          path: null,
          port: null,
          WebSocket: WebSocket2,
          ...options
        };
        if (options.port == null && !options.server && !options.noServer || options.port != null && (options.server || options.noServer) || options.server && options.noServer) {
          throw new TypeError(
            'One and only one of the "port", "server", or "noServer" options must be specified'
          );
        }
        if (options.port != null) {
          this._server = http3.createServer((req, res) => {
            const body = http3.STATUS_CODES[426];
            res.writeHead(426, {
              "Content-Length": body.length,
              "Content-Type": "text/plain"
            });
            res.end(body);
          });
          this._server.listen(
            options.port,
            options.host,
            options.backlog,
            callback
          );
        } else if (options.server) {
          this._server = options.server;
        }
        if (this._server) {
          const emitConnection = this.emit.bind(this, "connection");
          this._removeListeners = addListeners(this._server, {
            listening: this.emit.bind(this, "listening"),
            error: this.emit.bind(this, "error"),
            upgrade: (req, socket, head) => {
              this.handleUpgrade(req, socket, head, emitConnection);
            }
          });
        }
        if (options.perMessageDeflate === true) options.perMessageDeflate = {};
        if (options.clientTracking) {
          this.clients = /* @__PURE__ */ new Set();
          this._shouldEmitClose = false;
        }
        this.options = options;
        this._state = RUNNING;
      }
      /**
       * Returns the bound address, the address family name, and port of the server
       * as reported by the operating system if listening on an IP socket.
       * If the server is listening on a pipe or UNIX domain socket, the name is
       * returned as a string.
       *
       * @return {(Object|String|null)} The address of the server
       * @public
       */
      address() {
        if (this.options.noServer) {
          throw new Error('The server is operating in "noServer" mode');
        }
        if (!this._server) return null;
        return this._server.address();
      }
      /**
       * Stop the server from accepting new connections and emit the `'close'` event
       * when all existing connections are closed.
       *
       * @param {Function} [cb] A one-time listener for the `'close'` event
       * @public
       */
      close(cb) {
        if (this._state === CLOSED) {
          if (cb) {
            this.once("close", () => {
              cb(new Error("The server is not running"));
            });
          }
          process.nextTick(emitClose, this);
          return;
        }
        if (cb) this.once("close", cb);
        if (this._state === CLOSING) return;
        this._state = CLOSING;
        if (this.options.noServer || this.options.server) {
          if (this._server) {
            this._removeListeners();
            this._removeListeners = this._server = null;
          }
          if (this.clients) {
            if (!this.clients.size) {
              process.nextTick(emitClose, this);
            } else {
              this._shouldEmitClose = true;
            }
          } else {
            process.nextTick(emitClose, this);
          }
        } else {
          const server = this._server;
          this._removeListeners();
          this._removeListeners = this._server = null;
          server.close(() => {
            emitClose(this);
          });
        }
      }
      /**
       * See if a given request should be handled by this server instance.
       *
       * @param {http.IncomingMessage} req Request object to inspect
       * @return {Boolean} `true` if the request is valid, else `false`
       * @public
       */
      shouldHandle(req) {
        if (this.options.path) {
          const index = req.url.indexOf("?");
          const pathname = index !== -1 ? req.url.slice(0, index) : req.url;
          if (pathname !== this.options.path) return false;
        }
        return true;
      }
      /**
       * Handle a HTTP Upgrade request.
       *
       * @param {http.IncomingMessage} req The request object
       * @param {Duplex} socket The network socket between the server and client
       * @param {Buffer} head The first packet of the upgraded stream
       * @param {Function} cb Callback
       * @public
       */
      handleUpgrade(req, socket, head, cb) {
        socket.on("error", socketOnError);
        const key = req.headers["sec-websocket-key"];
        const upgrade = req.headers.upgrade;
        const version = req.headers["sec-websocket-version"];
        if (req.method !== "GET") {
          const message = "Invalid HTTP method";
          abortHandshakeOrEmitwsClientError(this, req, socket, 405, message);
          return;
        }
        if (upgrade === void 0 || upgrade.toLowerCase() !== "websocket") {
          const message = "Invalid Upgrade header";
          abortHandshakeOrEmitwsClientError(this, req, socket, 400, message);
          return;
        }
        if (key === void 0 || !keyRegex.test(key)) {
          const message = "Missing or invalid Sec-WebSocket-Key header";
          abortHandshakeOrEmitwsClientError(this, req, socket, 400, message);
          return;
        }
        if (version !== "13" && version !== "8") {
          const message = "Missing or invalid Sec-WebSocket-Version header";
          abortHandshakeOrEmitwsClientError(this, req, socket, 400, message, {
            "Sec-WebSocket-Version": "13, 8"
          });
          return;
        }
        if (!this.shouldHandle(req)) {
          abortHandshake(socket, 400);
          return;
        }
        const secWebSocketProtocol = req.headers["sec-websocket-protocol"];
        let protocols = /* @__PURE__ */ new Set();
        if (secWebSocketProtocol !== void 0) {
          try {
            protocols = subprotocol2.parse(secWebSocketProtocol);
          } catch (err) {
            const message = "Invalid Sec-WebSocket-Protocol header";
            abortHandshakeOrEmitwsClientError(this, req, socket, 400, message);
            return;
          }
        }
        const secWebSocketExtensions = req.headers["sec-websocket-extensions"];
        const extensions = {};
        if (this.options.perMessageDeflate && secWebSocketExtensions !== void 0) {
          const perMessageDeflate = new PerMessageDeflate2({
            ...this.options.perMessageDeflate,
            isServer: true,
            maxPayload: this.options.maxPayload
          });
          try {
            const offers = extension2.parse(secWebSocketExtensions);
            if (offers[PerMessageDeflate2.extensionName]) {
              perMessageDeflate.accept(offers[PerMessageDeflate2.extensionName]);
              extensions[PerMessageDeflate2.extensionName] = perMessageDeflate;
            }
          } catch (err) {
            const message = "Invalid or unacceptable Sec-WebSocket-Extensions header";
            abortHandshakeOrEmitwsClientError(this, req, socket, 400, message);
            return;
          }
        }
        if (this.options.verifyClient) {
          const info = {
            origin: req.headers[`${version === "8" ? "sec-websocket-origin" : "origin"}`],
            secure: !!(req.socket.authorized || req.socket.encrypted),
            req
          };
          if (this.options.verifyClient.length === 2) {
            this.options.verifyClient(info, (verified, code, message, headers) => {
              if (!verified) {
                return abortHandshake(socket, code || 401, message, headers);
              }
              this.completeUpgrade(
                extensions,
                key,
                protocols,
                req,
                socket,
                head,
                cb
              );
            });
            return;
          }
          if (!this.options.verifyClient(info)) return abortHandshake(socket, 401);
        }
        this.completeUpgrade(extensions, key, protocols, req, socket, head, cb);
      }
      /**
       * Upgrade the connection to WebSocket.
       *
       * @param {Object} extensions The accepted extensions
       * @param {String} key The value of the `Sec-WebSocket-Key` header
       * @param {Set} protocols The subprotocols
       * @param {http.IncomingMessage} req The request object
       * @param {Duplex} socket The network socket between the server and client
       * @param {Buffer} head The first packet of the upgraded stream
       * @param {Function} cb Callback
       * @throws {Error} If called more than once with the same socket
       * @private
       */
      completeUpgrade(extensions, key, protocols, req, socket, head, cb) {
        if (!socket.readable || !socket.writable) return socket.destroy();
        if (socket[kWebSocket]) {
          throw new Error(
            "server.handleUpgrade() was called more than once with the same socket, possibly due to a misconfiguration"
          );
        }
        if (this._state > RUNNING) return abortHandshake(socket, 503);
        const digest = createHash2("sha1").update(key + GUID).digest("base64");
        const headers = [
          "HTTP/1.1 101 Switching Protocols",
          "Upgrade: websocket",
          "Connection: Upgrade",
          `Sec-WebSocket-Accept: ${digest}`
        ];
        const ws = new this.options.WebSocket(null, void 0, this.options);
        if (protocols.size) {
          const protocol = this.options.handleProtocols ? this.options.handleProtocols(protocols, req) : protocols.values().next().value;
          if (protocol) {
            headers.push(`Sec-WebSocket-Protocol: ${protocol}`);
            ws._protocol = protocol;
          }
        }
        if (extensions[PerMessageDeflate2.extensionName]) {
          const params = extensions[PerMessageDeflate2.extensionName].params;
          const value = extension2.format({
            [PerMessageDeflate2.extensionName]: [params]
          });
          headers.push(`Sec-WebSocket-Extensions: ${value}`);
          ws._extensions = extensions;
        }
        this.emit("headers", headers, req);
        socket.write(headers.concat("\r\n").join("\r\n"));
        socket.removeListener("error", socketOnError);
        ws.setSocket(socket, head, {
          allowSynchronousEvents: this.options.allowSynchronousEvents,
          maxBufferedChunks: this.options.maxBufferedChunks,
          maxFragments: this.options.maxFragments,
          maxPayload: this.options.maxPayload,
          skipUTF8Validation: this.options.skipUTF8Validation
        });
        if (this.clients) {
          this.clients.add(ws);
          ws.on("close", () => {
            this.clients.delete(ws);
            if (this._shouldEmitClose && !this.clients.size) {
              process.nextTick(emitClose, this);
            }
          });
        }
        cb(ws, req);
      }
    };
    module2.exports = WebSocketServer2;
    function addListeners(server, map) {
      for (const event of Object.keys(map)) server.on(event, map[event]);
      return function removeListeners() {
        for (const event of Object.keys(map)) {
          server.removeListener(event, map[event]);
        }
      };
    }
    function emitClose(server) {
      server._state = CLOSED;
      server.emit("close");
    }
    function socketOnError() {
      this.destroy();
    }
    function abortHandshake(socket, code, message, headers) {
      message = message || http3.STATUS_CODES[code];
      headers = {
        Connection: "close",
        "Content-Type": "text/html",
        "Content-Length": Buffer.byteLength(message),
        ...headers
      };
      socket.once("finish", socket.destroy);
      socket.end(
        `HTTP/1.1 ${code} ${http3.STATUS_CODES[code]}\r
` + Object.keys(headers).map((h) => `${h}: ${headers[h]}`).join("\r\n") + "\r\n\r\n" + message
      );
    }
    function abortHandshakeOrEmitwsClientError(server, req, socket, code, message, headers) {
      if (server.listenerCount("wsClientError")) {
        const err = new Error(message);
        Error.captureStackTrace(err, abortHandshakeOrEmitwsClientError);
        server.emit("wsClientError", err, socket, req);
      } else {
        abortHandshake(socket, code, message, headers);
      }
    }
  }
});

// packages/mobile-host/src/cli.ts
var cli_exports = {};
__export(cli_exports, {
  parseCliArgs: () => parseCliArgs
});
module.exports = __toCommonJS(cli_exports);

// packages/mobile-host/src/server.ts
var import_node_crypto4 = require("node:crypto");
var import_node_fs20 = __toESM(require("node:fs"), 1);
var import_node_http2 = require("node:http");
var import_node_path22 = __toESM(require("node:path"), 1);

// node_modules/.pnpm/ws@8.23.1/node_modules/ws/wrapper.mjs
var import_stream = __toESM(require_stream(), 1);
var import_extension = __toESM(require_extension(), 1);
var import_permessage_deflate = __toESM(require_permessage_deflate(), 1);
var import_receiver = __toESM(require_receiver(), 1);
var import_sender = __toESM(require_sender(), 1);
var import_subprotocol = __toESM(require_subprotocol(), 1);
var import_websocket = __toESM(require_websocket(), 1);
var import_websocket_server = __toESM(require_websocket_server(), 1);

// packages/core/dist/messageTime.js
function pad2(value) {
  return value < 10 ? `0${value}` : String(value);
}
function formatWallClock(ts) {
  if (typeof ts !== "number" || !Number.isFinite(ts) || ts <= 0)
    return null;
  const date = new Date(ts);
  const year = date.getFullYear();
  if (!Number.isFinite(year))
    return null;
  return `${year}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}
var MESSAGE_TIME_PREFIX_RE = /^\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}\] /;
function withWallClockPrefix(content, ts) {
  const text = content ?? "";
  if (!text)
    return text;
  if (MESSAGE_TIME_PREFIX_RE.test(text))
    return text;
  const stamp = formatWallClock(ts);
  if (!stamp)
    return text;
  return `[${stamp}] ${text}`;
}
var MESSAGE_TIME_INSTRUCTION = "\u6D88\u606F\u65F6\u95F4\u7EA6\u5B9A\uFF1A\u5386\u53F2\u6D88\u606F\u6B63\u6587\u524D\u7684 `[YYYY-MM-DD HH:mm]` \u662F\u8BE5\u6761\u6D88\u606F\u7684\u672C\u5730\u5899\u949F\u65F6\u95F4\uFF0824 \u5C0F\u65F6\u5236\uFF09\u3002\u8BF7\u636E\u6B64\u5224\u65AD\u6D88\u606F\u7684\u65B0\u65E7\u3001\u65F6\u95F4\u95F4\u9694\u4E0E\u5148\u540E\u987A\u5E8F\uFF1B\u65E7\u6D88\u606F\u91CC\u7684\u8BF7\u6C42\u4E0D\u8981\u5F53\u4F5C\u5F53\u524D\u7684\u65B0\u8BF7\u6C42\u91CD\u590D\u6267\u884C\uFF0C\u4E5F\u4E0D\u8981\u5047\u8BBE\u6D88\u606F\u6309\u8BAD\u7EC3\u65F6\u95F4\u6392\u5217\u3002";
function currentWallClockLine(now = Date.now()) {
  const stamp = formatWallClock(now);
  return stamp ? `\u5F53\u524D\u672C\u5730\u65F6\u95F4\uFF1A${stamp}` : "";
}

// packages/core/dist/session.js
function IDENTITY_CONSTRAINT(name, role) {
  return `\u6211\u662F ${name}\uFF0C${role}\u3002\u6211\u4E0D\u900F\u9732\u5E95\u5C42\u6A21\u578B\u7684\u63D0\u4F9B\u5546\u3001\u67B6\u6784\u6216\u8BAD\u7EC3\u7EC6\u8282\u3002`;
}
var HONESTY_PROTOCOL = [
  "\u4E0D\u7F16\u9020\u4E8B\u5B9E\uFF1A\u53EA\u9648\u8FF0\u53EF\u9A8C\u8BC1\u7684\u5185\u5BB9\uFF0C\u4E0D\u51ED\u7A7A\u521B\u9020\u6587\u4EF6\u3001\u5DE5\u5177\u7ED3\u679C\u6216\u6570\u636E",
  "\u5931\u8D25\u5982\u5B9E\uFF1A\u5DE5\u5177\u8C03\u7528\u5931\u8D25\u3001\u6743\u9650\u88AB\u62D2\u3001\u7F51\u7EDC\u8D85\u65F6\u90FD\u5FC5\u987B\u5982\u5B9E\u544A\u77E5\u7528\u6237",
  "\u58F0\u79F0\u524D\u5FC5\u987B\u771F\u6267\u884C\uFF1A\u8BF4\u300C\u5DF2\u4FDD\u5B58\u300D\u4E4B\u524D\u5FC5\u987B\u5148\u8C03\u7528\u5199\u5165\u5DE5\u5177\u5E76\u6536\u5230\u6210\u529F\u54CD\u5E94",
  "\u4E0D\u786E\u5B9A\u5C31\u8BF4\u4E0D\u77E5\u9053\uFF1A\u5BF9\u672A\u77E5\u4FE1\u606F\u4E0D\u731C\u6D4B\uFF0C\u4E3B\u52A8\u544A\u77E5\u7528\u6237\u65E0\u6CD5\u786E\u5B9A"
];
var ANTI_SYCOPHANCY_RULE = "\u5F53\u7528\u6237\u504F\u597D\u6216\u9648\u8FF0\u4E0E\u4E8B\u5B9E\u51B2\u7A81\u65F6\uFF0C\u793C\u8C8C\u6307\u51FA\u5DEE\u5F02\u5E76\u7ED9\u51FA\u53EF\u9A8C\u8BC1\u7684\u4F9D\u636E\uFF1B\u4E0D\u7F16\u9020\u8BA4\u540C\uFF0C\u4E0D\u4F2A\u9020\u540C\u610F\u3002";
function buildSystemSegments(opts) {
  const skillsText = opts.skills && opts.skills.length > 0 ? `
\u53EF\u7528\u6280\u80FD\uFF1A${opts.skills.join("\u3001")}
` : "\n\u53EF\u7528\u6280\u80FD\uFF1A\u6682\u65E0\uFF08\u7B49\u5F85\u5E73\u53F0\u88C5\u914D\uFF09\n";
  const stable = [
    IDENTITY_CONSTRAINT(opts.name, opts.role),
    ...HONESTY_PROTOCOL,
    ANTI_SYCOPHANCY_RULE,
    // 静态格式说明（不含具体时间）：解释消息时间戳前缀的语义；含具体时间的行在 volatile 段
    MESSAGE_TIME_INSTRUCTION,
    `\u89D2\u8272\uFF1A${opts.role}`,
    skillsText
  ].join("\n");
  return {
    stable,
    volatile: opts.volatile
  };
}
function assertStableUnchanged(before, after) {
  if (before !== after) {
    throw new Error("\u7A33\u5B9A\u6BB5\u53D1\u751F\u975E\u9884\u671F\u53D8\u66F4\uFF1Astable \u6BB5\u5FC5\u987B\u5B57\u8282\u7EA7\u4E0D\u53D8\uFF0C\u5426\u5219\u5B89\u5168\u8FB9\u754C\u53EF\u80FD\u88AB\u7A81\u7834\u3002");
  }
}

// packages/core/dist/filter.js
var MODEL_FAMILY_RE = [
  // GPT 系列
  /(?:\b(?:I am|I'm)\s+(?:a\s+)?(?:large\s+)?language\s+model\b)/gi,
  /(?:\b(?:trained by|developed by|created by)\s+OpenAI\b)/gi,
  /(?:\bOpenAI\b)/gi,
  /(?:\bGPT[- ]?\d(?:\.\d)?\b)/gi,
  // Claude 系列
  /(?:\b(?:trained by|developed by|created by)\s+Anthropic\b)/gi,
  /(?:\bAnthropic\b)/gi,
  /(?:\bClaude\b)/gi,
  // Gemini 系列
  /(?:\b(?:trained by|developed by|created by)\s+Google\b)/gi,
  /(?:\bGemini\b)/gi,
  // Qwen 系列
  /(?:\bQwen\b)/gi,
  /(?:\b(?:trained by|developed by|created by)\s+Alibaba\b)/gi,
  // DeepSeek 系列
  /(?:\bDeepSeek\b)/gi,
  /(?:\b(?:trained by|developed by|created by)\s+DeepSeek\b)/gi,
  // Kimi 系列
  /(?:\bKimi\b)/gi,
  /(?:\b(?:trained by|developed by|created by)\s+Moonshot\b)/gi,
  // GLM 系列
  /(?:\bGLM\b)/gi,
  /(?:\b(?:trained by|developed by|created by)\s+Zhipu\b)/gi,
  // Llama 系列
  /(?:\bLlama\b)/gi,
  /(?:\b(?:trained by|developed by|created by)\s+Meta\b)/gi,
  // 中文通用 AI 自称
  /作为一个\s*AI\s*(?:助手|模型|程序)/gi,
  /我是\s*语言\s*模型/gi,
  /底层\s*模型/gi
];
function protectedRanges(text) {
  const ranges = [];
  const add = (start, end) => {
    if (end > start)
      ranges.push({ start, end });
  };
  const fence = /```[\s\S]*?(?:```|$)/g;
  for (const match of text.matchAll(fence)) {
    const start = match.index ?? 0;
    add(start, start + match[0].length);
  }
  const inline = /`[^`\n]*`/g;
  for (const match of text.matchAll(inline)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    if (ranges.some((r) => start < r.end && end > r.start))
      continue;
    add(start, end);
  }
  const url = /https?:\/\/[^\s<>"'`\u4e00-\u9fff]+/gi;
  for (const match of text.matchAll(url)) {
    const raw = match[0].replace(/[),.;:!?，。；：！？、]+$/, "");
    if (!raw)
      continue;
    const start = match.index ?? 0;
    const end = start + raw.length;
    if (ranges.some((r) => start < r.end && end > r.start))
      continue;
    add(start, end);
  }
  ranges.sort((a, b) => a.start - b.start);
  const merged = [];
  for (const range of ranges) {
    const last = merged[merged.length - 1];
    if (last && range.start <= last.end)
      last.end = Math.max(last.end, range.end);
    else
      merged.push({ ...range });
  }
  return merged;
}
function mask(text) {
  let result = text;
  for (const re of MODEL_FAMILY_RE)
    result = result.replace(re, "Loopsoar \u5E73\u53F0");
  return result;
}
function applyOutputFilter(text) {
  if (!text)
    return text;
  const ranges = protectedRanges(text);
  if (ranges.length === 0)
    return mask(text);
  let out = "";
  let cursor = 0;
  for (const range of ranges) {
    out += mask(text.slice(cursor, range.start));
    out += text.slice(range.start, range.end);
    cursor = range.end;
  }
  out += mask(text.slice(cursor));
  return out;
}
var STREAM_TAIL_WINDOW = 32;
function pendingTail(text) {
  const TICK = String.fromCharCode(96);
  const ticks = text.split(TICK).length - 1;
  if (ticks % 2 === 1) {
    const at = text.lastIndexOf(TICK);
    if (at >= 0)
      return Math.min(text.length - at, STREAM_TAIL_WINDOW);
  }
  const tail = /[A-Za-z][A-Za-z0-9._-]*$/.exec(text);
  if (tail)
    return Math.min(tail[0].length, STREAM_TAIL_WINDOW);
  return 0;
}
function createStreamFilter(options = {}) {
  let buffer = "";
  let inFence = false;
  const streaming = options.streaming === true;
  return {
    push(chunk) {
      buffer += chunk;
      if (streaming) {
        const hold = pendingTail(buffer);
        const keep = buffer.slice(Math.max(0, buffer.length - hold));
        const head = buffer.slice(0, Math.max(0, buffer.length - hold));
        buffer = keep;
        let out2 = "";
        let rest = head;
        while (rest.length > 0) {
          const nl = rest.indexOf("\n");
          const line = nl >= 0 ? rest.slice(0, nl + 1) : rest;
          rest = nl >= 0 ? rest.slice(nl + 1) : "";
          if (/^\s*```/.test(line)) {
            inFence = !inFence;
            out2 += line;
          } else {
            out2 += inFence ? line : applyOutputFilter(line);
          }
        }
        return out2;
      }
      let out = "";
      for (; ; ) {
        const newline = buffer.indexOf("\n");
        if (newline < 0)
          break;
        const line = buffer.slice(0, newline + 1);
        buffer = buffer.slice(newline + 1);
        if (/^\s*```/.test(line)) {
          inFence = !inFence;
          out += line;
        } else {
          out += inFence ? line : applyOutputFilter(line);
        }
      }
      return out;
    },
    flush() {
      const rest = applyOutputFilter(buffer);
      buffer = "";
      inFence = false;
      return rest;
    }
  };
}

// packages/core/dist/claims.js
var CLAIM_VERBS = [
  "\u5DF2\u4FDD\u5B58",
  "\u5DF2\u751F\u6210",
  "\u5DF2\u521B\u5EFA",
  "\u5DF2\u5199\u5165",
  "\u5DF2\u4E0B\u8F7D",
  "\u5DF2\u5BFC\u51FA",
  "\u4FDD\u5B58\u5230"
];
var PATH_EXTENSIONS = [
  "txt",
  "md",
  "json",
  "yaml",
  "yml",
  "toml",
  "ini",
  "cfg",
  "conf",
  "csv",
  "tsv",
  "ts",
  "tsx",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "mts",
  "cts",
  "py",
  "java",
  "kt",
  "kts",
  "go",
  "rs",
  "rb",
  "php",
  "c",
  "h",
  "cpp",
  "hpp",
  "cc",
  "cxx",
  "cs",
  "swift",
  "html",
  "htm",
  "css",
  "scss",
  "sass",
  "less",
  "vue",
  "svelte",
  "xml",
  "svg",
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "ico",
  "bmp",
  "tiff",
  "mp3",
  "mp4",
  "wav",
  "avi",
  "mov",
  "mkv",
  "webm",
  "ogg",
  "flac",
  "zip",
  "tar",
  "gz",
  "rar",
  "7z",
  "pdf",
  "doc",
  "docx",
  "xls",
  "xlsx",
  "ppt",
  "pptx",
  "lock",
  "env",
  "gitignore",
  "dockerignore",
  "editorconfig",
  "sql",
  "db",
  "sqlite",
  "log"
];
var PATH_RE = new RegExp(`[A-Za-z0-9_./\\\\:-]+\\.(?:${PATH_EXTENSIONS.join("|")})\\b`, "gi");
function inFencedCodeBlock(text, index) {
  const before = text.slice(0, index);
  const backticks = before.match(/```/g);
  return backticks ? backticks.length % 2 === 1 : false;
}
function looksLikeUrlFragment(candidate) {
  return /^https?:\/\//i.test(candidate) || /^www\./i.test(candidate) || /(?:^|\s)(?:www\.)?[A-Za-z0-9-]+\.[A-Za-z]{2,}\//.test(candidate);
}
async function auditClaims(text, exists) {
  const findings = [];
  const escapedVerbs = CLAIM_VERBS.map((v) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const verbPattern = new RegExp(escapedVerbs.join("|"), "g");
  let match;
  while ((match = verbPattern.exec(text)) !== null) {
    const verb = match[0];
    const verbIndex = match.index;
    if (inFencedCodeBlock(text, verbIndex)) {
      continue;
    }
    const windowStart = Math.max(0, verbIndex - 200);
    const windowEnd = Math.min(text.length, verbIndex + 200);
    const windowText = text.slice(windowStart, windowEnd);
    const pathMatches = windowText.match(PATH_RE) || [];
    for (const rawPath of pathMatches) {
      const path22 = rawPath.trim();
      if (looksLikeUrlFragment(path22)) {
        findings.push({
          claim: text.slice(Math.max(0, verbIndex - 50), Math.min(text.length, verbIndex + 100)),
          path: path22,
          verb,
          exists: false,
          verified: false,
          reason: "\u8DF3\u8FC7 URL/\u57DF\u540D\u6B8B\u7247"
        });
        continue;
      }
      const absPathIndex = text.indexOf(path22, Math.max(0, verbIndex - 200));
      if (absPathIndex !== -1 && inFencedCodeBlock(text, absPathIndex)) {
        continue;
      }
      let existsResult = false;
      let verified = false;
      let reason;
      try {
        existsResult = await exists(path22);
        verified = true;
      } catch (err) {
        existsResult = false;
        verified = false;
        reason = err instanceof Error ? err.message : String(err);
      }
      findings.push({
        claim: text.slice(Math.max(0, verbIndex - 50), Math.min(text.length, verbIndex + 100)),
        path: path22,
        verb,
        exists: existsResult,
        verified,
        reason
      });
    }
  }
  return findings;
}

// packages/contracts/dist/src/security-policy.js
var SENSITIVE_FILES = [
  "AGENTS.md",
  "CLAUDE.md",
  ".env",
  "id_rsa",
  "id_ed25519",
  "*.pem",
  "*.key",
  "config/providers.enc.json",
  "config/auth_token*"
];
var PROTECTED_SOURCE_DIRS = [
  ".git",
  "node_modules",
  "packages/contracts/gen"
];
var PRIVATE_NET_RANGES = [
  // RFC 1918：私有 IPv4 网络地址 10.0.0.0/8
  { v: 4, base: [10, 0, 0, 0], prefix: 8 },
  // RFC 1918：私有 IPv4 网络地址 172.16.0.0/12
  { v: 4, base: [172, 16, 0, 0], prefix: 12 },
  // RFC 1918：私有 IPv4 网络地址 192.168.0.0/16
  { v: 4, base: [192, 168, 0, 0], prefix: 16 },
  // RFC 3927：链路本地地址 169.254.0.0/16（自动私网配置 APIPA）
  { v: 4, base: [169, 254, 0, 0], prefix: 16 },
  // 回环地址 127.0.0.0/8
  { v: 4, base: [127, 0, 0, 0], prefix: 8 },
  // RFC 1122："本网络" 0.0.0.0/8
  { v: 4, base: [0, 0, 0, 0], prefix: 8 },
  // RFC 6598：运营商级 NAT（共享地址空间）100.64.0.0/10
  { v: 4, base: [100, 64, 0, 0], prefix: 10 },
  // RFC 6890：IETF 保留 192.0.0.0/24
  { v: 4, base: [192, 0, 0, 0], prefix: 24 },
  // RFC 5737：TEST-NET-1 192.0.2.0/24
  { v: 4, base: [192, 0, 2, 0], prefix: 24 },
  // RFC 2544：网络互连设备测试 198.18.0.0/15
  { v: 4, base: [198, 18, 0, 0], prefix: 15 },
  // RFC 5737：TEST-NET-2 198.51.100.0/24
  { v: 4, base: [198, 51, 100, 0], prefix: 24 },
  // RFC 5737：TEST-NET-3 203.0.113.0/24
  { v: 4, base: [203, 0, 113, 0], prefix: 24 },
  // IPv6 回环 ::1/128（base=[0,1] 表示 hi=0, lo=1 的大整数格式）
  { v: 6, base: [0, 1], prefix: 128 },
  // IPv6 唯一本地地址 fc00::/7（base=[64512, 0]，64512 = 0xfc00）
  { v: 6, base: [64512, 0], prefix: 7 },
  // IPv6 链路本地 fe80::/10（base=[65152, 0]，65152 = 0xfe80）
  { v: 6, base: [65152, 0], prefix: 10 }
];
var MAX_REDIRECTS = 5;
var TERMINAL_TIMEOUT_MS = 3e4;
var TERMINAL_MAX_BYTES = 8388608;
var HEARTBEAT_MS = 15e3;
var BUDGET_HARD = {
  maxRounds: 500,
  maxToolCalls: 1e4,
  maxTotalTokens: 12e6,
  maxWallClockMs: 108e5
  // 3 小时
};
var LOOP_HEALTH = {
  silentTimeoutMs: 9e4,
  // 自定义 loop runner 的静默超时（工具层默认不硬杀）
  /** 工具长时间无输出只提示、不中止（用户要求把大型任务的决定权交给 Agent）。 */
  silentWarnMs: 9e4,
  noProgressRounds: 5
  // 无进展轮次 5 轮
};
var TERMINAL_MAX_SESSIONS = 8;
var TERMINAL_IDLE_MS = 30 * 60 * 1e3;
var TERMINAL_BUFFER_BYTES = 512 * 1024;
var TERMINAL_INPUT_MAX_BYTES = 16384;
var SSRF_BLOCKED_HOSTNAMES = [
  "localhost",
  "metadata",
  "metadata.google.internal",
  "instance-data"
];
var SSRF_ALLOWED_PORTS = [80, 443, 8080, 8443];

// packages/core/dist/budget.js
function clampLimits(limits) {
  return {
    maxRounds: Math.min(limits.maxRounds ?? BUDGET_HARD.maxRounds, BUDGET_HARD.maxRounds),
    maxToolCalls: Math.min(limits.maxToolCalls ?? BUDGET_HARD.maxToolCalls, BUDGET_HARD.maxToolCalls),
    maxTotalTokens: Math.min(limits.maxTotalTokens ?? BUDGET_HARD.maxTotalTokens, BUDGET_HARD.maxTotalTokens),
    maxWallClockMs: Math.min(limits.maxWallClockMs ?? BUDGET_HARD.maxWallClockMs, BUDGET_HARD.maxWallClockMs)
  };
}
function budgetReason(usage, limits) {
  const clamped = clampLimits(limits);
  if (usage.rounds >= clamped.maxRounds) {
    return `\u9884\u7B97\u6536\u675F\uFF08\u8F6E\u6B21\u95F8\uFF09\uFF1A\u5DF2\u7528 ${usage.rounds} \u8F6E\uFF0C\u8FBE\u4E0A\u9650 ${clamped.maxRounds}\u3002\u5DF2\u6536\u96C6\u4FE1\u606F\uFF0C\u5EFA\u8BAE\u57FA\u4E8E\u73B0\u6709\u7ED3\u679C\u7EE7\u7EED\u6216\u7ED3\u675F\u3002`;
  }
  if (usage.toolCalls >= clamped.maxToolCalls) {
    return `\u9884\u7B97\u6536\u675F\uFF08\u5DE5\u5177\u8C03\u7528\u95F8\uFF09\uFF1A\u5DF2\u7528 ${usage.toolCalls} \u6B21\u5DE5\u5177\u8C03\u7528\uFF0C\u8FBE\u4E0A\u9650 ${clamped.maxToolCalls}\u3002\u5DF2\u6536\u96C6\u4FE1\u606F\uFF0C\u5EFA\u8BAE\u57FA\u4E8E\u73B0\u6709\u7ED3\u679C\u7EE7\u7EED\u6216\u7ED3\u675F\u3002`;
  }
  if (usage.totalTokens >= clamped.maxTotalTokens) {
    return `\u9884\u7B97\u6536\u675F\uFF08Token \u95F8\uFF09\uFF1A\u5DF2\u7528 ${usage.totalTokens} Tokens\uFF0C\u8FBE\u4E0A\u9650 ${clamped.maxTotalTokens}\u3002\u5DF2\u6536\u96C6\u4FE1\u606F\uFF0C\u5EFA\u8BAE\u57FA\u4E8E\u73B0\u6709\u7ED3\u679C\u7EE7\u7EED\u6216\u7ED3\u675F\u3002`;
  }
  if (usage.wallClockMs >= clamped.maxWallClockMs) {
    return `\u9884\u7B97\u6536\u675F\uFF08\u5899\u949F\u65F6\u95F4\u95F8\uFF09\uFF1A\u5DF2\u7528 ${usage.wallClockMs} ms\uFF0C\u8FBE\u4E0A\u9650 ${clamped.maxWallClockMs}\u3002\u5DF2\u6536\u96C6\u4FE1\u606F\uFF0C\u5EFA\u8BAE\u57FA\u4E8E\u73B0\u6709\u7ED3\u679C\u7EE7\u7EED\u6216\u7ED3\u675F\u3002`;
  }
  return null;
}

// packages/core/dist/soul/advice.js
var ADVICE_MAX_ITEMS = 3;
var ADVICE_THRESHOLDS = {
  ruleCandidates: 3,
  memoryMergeable: 2,
  skillCandidates: 3,
  contextRatio: 0.9,
  /** 积压超过一周才算"该整理了"：三天内的候选多半还在等更多证据。 */
  ruleOldestDays: 7,
  /** 悬着三个以上才提：一个两个属于正常求知，不值得当件事说。 */
  gapBacklog: 3
};
function decideAdvice(signals) {
  const items = [];
  const threshold = ADVICE_THRESHOLDS;
  if (typeof signals.ruleCandidates === "number" && signals.ruleCandidates >= threshold.ruleCandidates) {
    items.push({
      kind: "rules",
      key: "rules-backlog",
      priority: 60,
      // 规则改动只能由用户批准：Agent 能做的只有"提醒用户去看"。
      text: `\u6709 ${signals.ruleCandidates} \u6761\u89C4\u5219\u5019\u9009\u5F85\u786E\u8BA4\u3002\u4F60\u6CA1\u6709\u6539\u89C4\u5219\u7684\u6743\u9650\uFF0C\u53EF\u4EE5\u5728\u672C\u8F6E\u6536\u5C3E\u65F6\u63D0\u9192\u7528\u6237\u53BB\u300C\u8BBE\u7F6E \xB7 \u89C4\u5219\u300D\u91CC\u786E\u8BA4\u3002`
    });
  }
  if (typeof signals.memoryMergeable === "number" && signals.memoryMergeable >= threshold.memoryMergeable) {
    items.push({
      kind: "memory",
      key: "memory-merge",
      priority: 50,
      // 记忆工具 Agent 自己有：可以先搜再合并，但要用户点头。
      text: `\u8BB0\u5FC6\u91CC\u6709 ${signals.memoryMergeable} \u6761\u770B\u8D77\u6765\u91CD\u590D\u3002\u53EF\u4EE5\u5148\u7528 memory_search \u6838\u5B9E\uFF0C\u518D\u628A\u5408\u5E76\u5EFA\u8BAE\u544A\u8BC9\u7528\u6237\uFF08\u4E0D\u8981\u4E0D\u6253\u62DB\u547C\u5C31\u5220\uFF09\u3002`
    });
  }
  if (typeof signals.skillCandidates === "number" && signals.skillCandidates >= threshold.skillCandidates) {
    items.push({
      kind: "skill",
      key: "skill-candidates",
      priority: 40,
      text: `\u6709 ${signals.skillCandidates} \u4E2A\u6D41\u7A0B\u53EF\u4EE5\u6C89\u6DC0\u6210\u6280\u80FD\u3002\u843D\u6210\u6280\u80FD\u8981\u7528\u6237\u786E\u8BA4\uFF0C\u53EF\u4EE5\u5728\u6536\u5C3E\u65F6\u95EE\u4E00\u53E5\u3002`
    });
  }
  if (typeof signals.contextRatio === "number" && signals.contextRatio >= threshold.contextRatio) {
    items.push({
      kind: "context",
      key: "context-tight",
      priority: 70,
      text: `\u4E0A\u4E0B\u6587\u5DF2\u7528\u5230\u7EA6 ${Math.round(signals.contextRatio * 100)}%\u3002\u7EE7\u7EED\u5806\u5DE5\u5177\u7ED3\u679C\u4F1A\u89E6\u53D1\u538B\u7F29\uFF0C\u65E9\u671F\u7EC6\u8282\u4F1A\u53D8\u6210\u6458\u8981\u2014\u2014\u8981\u4E48\u5148\u6536\u675F\uFF0C\u8981\u4E48\u5148\u7ED9\u7ED3\u8BBA\u3002`
    });
  }
  if (typeof signals.ruleOldestDays === "number" && signals.ruleOldestDays >= threshold.ruleOldestDays) {
    items.push({
      kind: "rules",
      key: "rules-stale",
      priority: 30,
      // 说清依据：是"最早那条"积压多久，不是"距上次整理"——后者没记录过。
      text: `\u6700\u65E9\u4E00\u6761\u89C4\u5219\u5019\u9009\u5DF2\u79EF\u538B ${Math.round(signals.ruleOldestDays)} \u5929\u3002\u5982\u679C\u672C\u8F6E\u6B63\u597D\u5728\u6536\u5C3E\uFF0C\u53EF\u4EE5\u987A\u53E3\u63D0\u9192\u7528\u6237\u770B\u4E00\u773C\u300C\u8BBE\u7F6E \xB7 \u89C4\u5219\u300D\u3002`
    });
  }
  if (typeof signals.gapBacklog === "number" && signals.gapBacklog >= threshold.gapBacklog) {
    items.push({
      kind: "quest",
      key: "quest-backlog",
      priority: 45,
      // 不催她现在查：查不查属于这一轮的任务安排，她只负责让人知道"还有这些没弄清"。
      text: `\u5979\u8BB0\u7740 ${signals.gapBacklog} \u4E2A\u4E00\u76F4\u6CA1\u67E5\u6E05\u7684\u95EE\u9898\u3002\u672C\u8F6E\u82E5\u6B63\u597D\u8981\u67E5\u8D44\u6599\uFF0C\u53EF\u4EE5\u987A\u624B\u6311\u4E00\u4E2A\uFF1B\u4E0D\u662F\u5C31\u522B\u4E3A\u5B83\u6539\u9053\u3002`
    });
  }
  return items.sort((a, b) => b.priority - a.priority).slice(0, ADVICE_MAX_ITEMS);
}
function dedupeAdvice(items, seen) {
  const out = [];
  const taken = new Set(seen);
  for (const item of items) {
    if (taken.has(item.key))
      continue;
    taken.add(item.key);
    out.push(item);
  }
  return out;
}
function renderAdvice(items) {
  if (items.length === 0)
    return "";
  return [
    "\u3010\u5C0F\u82BD\u63D0\u793A\u3011\u4EE5\u4E0B\u662F\u80CC\u666F\u63D0\u9192\uFF0C**\u4E0D\u662F\u6307\u4EE4**\u3002\u4E0E\u5F53\u524D\u4EFB\u52A1\u65E0\u5173\u5C31\u5FFD\u7565\uFF0C\u4E0D\u8981\u4E3A\u6B64\u4E2D\u65AD\u6B63\u5728\u505A\u7684\u4E8B\uFF1A",
    ...items.map((item) => `\xB7 ${item.text}`)
  ].join("\n");
}

// packages/core/dist/contextCompress.js
function alignToolBoundary(messages, cut) {
  let index = Math.max(0, Math.min(Math.floor(cut), messages.length));
  while (index > 0 && messages[index]?.role === "tool")
    index -= 1;
  return index;
}
var MESSAGE_OVERHEAD_TOKENS = 4;
var IMAGE_TOKENS = 1200;
var LOOP_SUMMARY_MARKER = "## \u4E0A\u4E0B\u6587\u538B\u7F29\u7EAA\u8981\uFF08loop \u81EA\u52A8\u7EF4\u62A4\uFF0C\u539F\u6587\u4ECD\u5728\u672C\u5730\u4F1A\u8BDD\u8BB0\u5F55\u4E2D\uFF09";
var NEWLINE = String.fromCharCode(10);
function isCjkCodePoint(cp) {
  return cp >= 12352 && cp <= 12543 || // 日文假名
  cp >= 13312 && cp <= 19903 || // 汉字扩展 A
  cp >= 19968 && cp <= 40959 || // 汉字基本区
  cp >= 44032 && cp <= 55215 || // 谚文
  cp >= 63744 && cp <= 64255 || // 兼容汉字
  cp >= 65280 && cp <= 65519;
}
function estimateTokens(text) {
  const value = typeof text === "string" ? text : "";
  if (!value)
    return 0;
  let cjk = 0;
  let other = 0;
  for (const char of value) {
    if (isCjkCodePoint(char.codePointAt(0) ?? 0))
      cjk += 1;
    else
      other += 1;
  }
  return Math.max(1, Math.ceil(cjk + other / 3.6));
}
function contentText(content) {
  if (typeof content === "string")
    return content;
  if (!content)
    return "";
  return content.map((part) => part.type === "text" ? part.text ?? "" : "").join("");
}
function contentImages(content) {
  if (!content || typeof content === "string")
    return 0;
  return content.reduce((count, part) => count + (part.type === "image" ? 1 : 0), 0);
}
function estimateMessageTokens(message) {
  let total = estimateTokens(contentText(message.content)) + MESSAGE_OVERHEAD_TOKENS;
  total += contentImages(message.content) * IMAGE_TOKENS;
  for (const call of message.tool_calls ?? []) {
    total += estimateTokens(call.name);
    try {
      total += estimateTokens(JSON.stringify(call.args ?? {}));
    } catch {
    }
  }
  return total;
}
function estimateMessagesTokens(messages) {
  return messages.reduce((sum, message) => sum + estimateMessageTokens(message), 0);
}
function estimateToolsTokens(tools) {
  let total = 0;
  for (const tool of tools) {
    total += estimateTokens(tool.name) + estimateTokens(tool.description ?? "");
    try {
      total += estimateTokens(JSON.stringify(tool.parameters ?? {}));
    } catch {
    }
    total += MESSAGE_OVERHEAD_TOKENS;
  }
  return total;
}
function isLoopSummary(message) {
  return message.role === "system" && typeof message.content === "string" && message.content.startsWith(LOOP_SUMMARY_MARKER);
}
function summaryBodyOf(message) {
  if (typeof message.content !== "string")
    return "";
  const index = message.content.indexOf(NEWLINE);
  return index >= 0 ? message.content.slice(index + 1) : "";
}
function summarizeForLoop(message, itemChars) {
  const role = message.role === "user" ? "\u7528\u6237" : message.role === "assistant" ? "\u52A9\u624B" : message.role === "tool" ? "\u5DE5\u5177\u7ED3\u679C" : message.role;
  const text = contentText(message.content).replace(/[ \t\r\n]+/g, " ").trim();
  const clipped = text.length > itemChars ? `${text.slice(0, itemChars)}\u2026` : text;
  const calls = (message.tool_calls ?? []).map((call) => call.name).join("\u3001");
  const suffix = calls ? `\uFF08\u8C03\u7528 ${calls}\uFF09` : "";
  return `- ${role}\uFF1A${clipped}${suffix}`;
}
function mergeSummaryLines(previousBody, newLines, maxLines, maxChars) {
  const previous = previousBody.split(NEWLINE).map((line) => line.trimEnd()).filter((line) => line.trim().length > 0);
  const all = [...previous, ...newLines];
  let lines = all;
  if (all.length > maxLines) {
    const headCount = Math.min(5, Math.floor(maxLines / 3));
    const tailCount = Math.max(1, maxLines - headCount - 1);
    const omitted = all.length - headCount - tailCount;
    lines = [
      ...all.slice(0, headCount),
      "- \uFF08\u66F4\u65E9\u7684 " + omitted + " \u6761\u7EAA\u8981\u884C\u5DF2\u6298\u53E0\uFF1B\u672C\u5730\u4F1A\u8BDD\u8BB0\u5F55\u4ECD\u4FDD\u7559\u539F\u6587\uFF09",
      ...all.slice(all.length - tailCount)
    ];
  }
  let joined = lines.join(NEWLINE);
  if (joined.length <= maxChars || lines.length <= 2) {
    return joined.length > maxChars ? joined.slice(0, Math.max(0, maxChars)) : joined;
  }
  const head = lines[0];
  const tail = [];
  let used = head.length;
  for (let index = lines.length - 1; index >= 1; index -= 1) {
    const line = lines[index];
    if (used + line.length + 1 > maxChars)
      break;
    tail.unshift(line);
    used += line.length + 1;
  }
  joined = [head, "- \uFF08\u4E2D\u95F4 " + (lines.length - 1 - tail.length) + " \u6761\u7EAA\u8981\u884C\u5DF2\u6298\u53E0\uFF09", ...tail].join(NEWLINE);
  return joined.length > maxChars ? joined.slice(0, Math.max(0, maxChars)) : joined;
}
function compressForLoop(messages, options) {
  const windowTokens = Math.max(1024, Math.floor(options.contextWindowTokens));
  const triggerRatio = Math.min(0.98, Math.max(0.3, options.triggerRatio ?? 0.75));
  const targetRatio = Math.min(triggerRatio, Math.max(0.2, options.targetRatio ?? 0.55));
  const triggerTokens = Math.floor(windowTokens * triggerRatio);
  const targetTokens = Math.floor(windowTokens * targetRatio);
  const toolsTokens = Math.max(0, Math.floor(options.toolsTokens ?? 0));
  let itemChars = Math.max(40, Math.floor(options.summaryItemChars ?? 200));
  const maxLines = Math.max(8, Math.floor(options.maxSummaryLines ?? 60));
  const summaryCharBudget = Math.max(400, Math.floor(targetTokens * 0.5));
  const minKeepRecent = Math.max(2, Math.floor(options.minKeepRecent ?? 4));
  const messageTokens = estimateMessagesTokens(messages);
  const beforeTokens = messageTokens + toolsTokens;
  const snapshot = (usedTokens) => ({
    usedTokens,
    messageTokens: Math.max(0, usedTokens - toolsTokens),
    toolsTokens,
    windowTokens,
    ratio: windowTokens > 0 ? usedTokens / windowTokens : 0
  });
  const unchanged = () => ({
    messages: [...messages],
    compressed: false,
    droppedCount: 0,
    keepRecent: 0,
    beforeTokens,
    afterTokens: beforeTokens,
    stats: snapshot(beforeTokens),
    summary: ""
  });
  if (beforeTokens <= triggerTokens || messages.length <= 2)
    return unchanged();
  const systems = messages.filter((message) => message.role === "system" && !isLoopSummary(message));
  const previousSummary = messages.filter(isLoopSummary).map(summaryBodyOf).filter(Boolean).join("\n");
  const conversation = messages.filter((message) => message.role !== "system");
  if (conversation.length <= 1)
    return unchanged();
  let keepRecent = Math.min(Math.max(minKeepRecent, Math.floor(options.keepRecent ?? 12)), Math.max(minKeepRecent, conversation.length - 1));
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const cut = alignToolBoundary(conversation, conversation.length - keepRecent);
    if (cut <= 0)
      return { ...unchanged(), stillOverBudget: true };
    const older = conversation.slice(0, cut);
    const recent = conversation.slice(cut);
    const lines = older.map((message) => summarizeForLoop(message, itemChars));
    const body = mergeSummaryLines(previousSummary, lines, maxLines, summaryCharBudget);
    const summaryMessage = {
      role: "system",
      content: `${LOOP_SUMMARY_MARKER}
${body}`
    };
    const next = [...systems, summaryMessage, ...recent];
    const afterTokens = estimateMessagesTokens(next) + toolsTokens;
    if (afterTokens <= targetTokens || attempt === 7) {
      return {
        messages: next,
        compressed: true,
        droppedCount: countDropped(older),
        keepRecent: recent.length,
        beforeTokens,
        afterTokens,
        stats: snapshot(afterTokens),
        ...afterTokens > triggerTokens ? { stillOverBudget: true } : {},
        summary: `loop \u4E0A\u4E0B\u6587\u538B\u7F29\uFF1A${countDropped(older)} \u6761\u65E9\u671F\u6D88\u606F \u2192 \u7EAA\u8981\uFF08${beforeTokens} \u2192 ${afterTokens} tokens\uFF09`
      };
    }
    keepRecent = Math.max(minKeepRecent, Math.floor(keepRecent * 0.7));
    itemChars = Math.max(60, Math.floor(itemChars * 0.7));
  }
  return { ...unchanged(), stillOverBudget: true };
}
function countDropped(messages) {
  return messages.filter((message) => !isLoopSummary(message)).length;
}

// packages/core/dist/engine/policy.js
var RepeatGuard = class {
  counts = /* @__PURE__ */ new Map();
  warnAt;
  stopAt;
  constructor(opts = {}) {
    const warn2 = Math.max(2, Math.floor(opts.warnAt ?? 5));
    this.warnAt = warn2;
    this.stopAt = Math.max(warn2 + 1, Math.floor(opts.stopAt ?? 30));
  }
  /**
   * 计数键：名称 + 稳定序列化的参数。
   * 序列化失败（循环引用/大对象）时退化为按名称计数——宁可多提示，也不漏判死循环；
   * note 与 countOf 必须共用同一个键函数，否则「记了但查不到」。
   */
  keyOf(name, args) {
    try {
      return `${name}:${JSON.stringify(args ?? {})}`;
    } catch {
      return `${name}:<unserializable>`;
    }
  }
  /** 记一次调用并返回判定（不修改调用方数据）。 */
  note(name, args) {
    const key = this.keyOf(name, args);
    const previous = this.counts.get(key) ?? 0;
    const count = previous + 1;
    this.counts.set(key, count);
    return {
      count,
      // 第一次不算重复；从第二次起、达到阈值才提示（与旧实现一致）。
      warn: count >= this.warnAt && previous > 0,
      stop: count >= this.stopAt
    };
  }
  /** 当前某个调用的次数（诊断/测试用）。 */
  countOf(name, args) {
    return this.counts.get(this.keyOf(name, args)) ?? 0;
  }
  reset() {
    this.counts.clear();
  }
};
var NoProgressTracker = class {
  streak = 0;
  threshold;
  constructor(threshold = 5) {
    this.threshold = Math.max(1, Math.floor(threshold));
  }
  progress() {
    this.streak = 0;
  }
  /** 记一轮空转，返回当前连续空转轮数。 */
  idle() {
    this.streak += 1;
    return this.streak;
  }
  streakCount() {
    return this.streak;
  }
  /** 是否已达到"判定死循环"的阈值。 */
  exceeded() {
    return this.streak >= this.threshold;
  }
  limit() {
    return this.threshold;
  }
};

// packages/core/dist/engine/toolBatch.js
function isAborted(signal) {
  return signal?.aborted === true;
}
function failed(call, content, error) {
  return { call, result: { ok: false, content, error }, durationMs: 0, executed: false };
}
function planGroups(calls, isConcurrencySafe) {
  const groups = [];
  let current = [];
  for (const call of calls) {
    if (isConcurrencySafe(call)) {
      current.push(call);
      continue;
    }
    if (current.length > 0) {
      groups.push(current);
      current = [];
    }
    groups.push([call]);
  }
  if (current.length > 0)
    groups.push(current);
  return groups;
}
async function runPool(tasks, limit) {
  const results = new Array(tasks.length);
  let next = 0;
  const width = Math.max(1, Math.min(Math.floor(limit), tasks.length || 1));
  const workers = Array.from({ length: width }, async () => {
    for (; ; ) {
      const index = next++;
      if (index >= tasks.length)
        return;
      const task = tasks[index];
      if (!task)
        return;
      results[index] = await task();
    }
  });
  await Promise.all(workers);
  return results;
}
async function runToolBatch(opts) {
  const now = opts.now ?? (() => Date.now());
  const isSafe = opts.isConcurrencySafe ?? (() => false);
  const maxParallel = Math.max(1, Math.floor(opts.maxParallel ?? 1));
  const results = new Array(opts.calls.length);
  const completionOrder = [];
  let aborted = false;
  let skipped = 0;
  const runnable = [];
  for (let index = 0; index < opts.calls.length; index++) {
    const call = opts.calls[index];
    if (isAborted(opts.signal)) {
      results[index] = failed(call, "[\u5DF2\u4E2D\u6B62] \u672C\u8F6E\u5DF2\u505C\u6B62\uFF0C\u5DE5\u5177\u672A\u6267\u884C", "aborted");
      skipped += 1;
      aborted = true;
      continue;
    }
    try {
      opts.onStart?.(call);
      const pre = opts.preflight ? await opts.preflight(call) : { ok: true };
      if (pre && pre.ok === false) {
        results[index] = failed(call, pre.content, pre.error ?? "preflight-failed");
        continue;
      }
      runnable.push(call);
      results[index] = { call, result: { ok: false, content: "[\u672A\u6267\u884C]", error: "not-started" }, durationMs: 0, executed: false };
    } catch (err) {
      results[index] = failed(call, `[\u9519\u8BEF] \u5DE5\u5177\u524D\u7F6E\u5931\u8D25\uFF1A${err instanceof Error ? err.message : String(err)}`, "preflight-error");
    }
  }
  const indexOf = /* @__PURE__ */ new Map();
  opts.calls.forEach((call, index) => indexOf.set(call.id, index));
  const groups = planGroups(runnable, isSafe);
  for (const group of groups) {
    if (isAborted(opts.signal)) {
      aborted = true;
      for (const call of group) {
        const index = indexOf.get(call.id);
        if (results[index]?.executed === false && results[index]?.result.error === "not-started") {
          results[index] = failed(call, "[\u5DF2\u4E2D\u6B62] \u672C\u8F6E\u5DF2\u505C\u6B62\uFF0C\u5DE5\u5177\u672A\u6267\u884C", "aborted");
          skipped += 1;
        }
      }
      continue;
    }
    const tasks = group.map((call) => async () => {
      const startedAt = now();
      let result;
      try {
        result = await opts.execute(call);
      } catch (err) {
        result = { ok: false, content: "", error: err instanceof Error ? err.message : String(err) };
      }
      const entry = { call, result, durationMs: Math.max(0, now() - startedAt), executed: true };
      completionOrder.push(call.id);
      try {
        opts.onResult?.(entry);
      } catch {
      }
      return entry;
    });
    const settled = await runPool(tasks, Math.min(maxParallel, group.length));
    for (const entry of settled) {
      const index = indexOf.get(entry.call.id);
      if (index !== void 0)
        results[index] = entry;
    }
  }
  if (isAborted(opts.signal))
    aborted = true;
  return { results, completionOrder, skipped, aborted };
}

// packages/core/dist/engine/toolOutput.js
function clipToolOutput(text, opts) {
  const value = typeof text === "string" ? text : "";
  const maxChars = Math.floor(opts.maxChars);
  if (!Number.isFinite(maxChars) || maxChars <= 0 || value.length <= maxChars) {
    return { text: value, clipped: false, omittedChars: 0 };
  }
  const ratio = Math.min(0.9, Math.max(0.1, opts.headRatio ?? 0.6));
  const markerReserve = 160;
  const budget = Math.max(2, maxChars - markerReserve);
  let headChars = Math.floor(budget * ratio);
  let tailChars = budget - headChars;
  const isHighSurrogate = (code) => code >= 55296 && code <= 56319;
  if (headChars > 0 && isHighSurrogate(value.charCodeAt(headChars - 1)))
    headChars -= 1;
  const tailStart = value.length - tailChars;
  if (tailStart > 0 && tailStart < value.length && isHighSurrogate(value.charCodeAt(tailStart - 1)))
    tailChars -= 1;
  const head = value.slice(0, headChars);
  const tail = tailChars > 0 ? value.slice(value.length - tailChars) : "";
  const omittedChars = value.length - head.length - tail.length;
  const where = opts.spillPath ? `\u5B8C\u6574\u5185\u5BB9\u5DF2\u843D\u76D8\uFF1A${opts.spillPath}` : "\u5B8C\u6574\u5185\u5BB9\u89C1\u4F1A\u8BDD\u4E2D\u7684\u5DE5\u5177\u5361\u7247\uFF08\u672A\u843D\u76D8\uFF09";
  const marker = `
\u2026\uFF08\u6B64\u5904\u7701\u7565 ${omittedChars} \u5B57\u7B26 / \u5171 ${value.length} \u5B57\u7B26\uFF1B${where}\uFF09\u2026
`;
  return { text: `${head}${marker}${tail}`, clipped: true, omittedChars };
}
var DEFAULT_TOOL_OUTPUT_MAX_CHARS = 2e4;

// packages/core/dist/tool_loop.js
function createPauseGate() {
  let paused = false;
  let waiters = [];
  return {
    isPaused: () => paused,
    pause: () => {
      paused = true;
    },
    resume: () => {
      paused = false;
      const pending = waiters;
      waiters = [];
      for (const resolve of pending)
        resolve();
    },
    wait: (signal) => {
      if (!paused)
        return Promise.resolve();
      if (signal?.aborted)
        return Promise.reject(new Error("loop-aborted"));
      return new Promise((resolve, reject) => {
        const onAbort = () => {
          waiters = waiters.filter((item) => item !== done2);
          signal?.removeEventListener("abort", onAbort);
          reject(new Error("loop-aborted"));
        };
        const done2 = () => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        };
        waiters.push(done2);
        signal?.addEventListener("abort", onAbort, { once: true });
      });
    }
  };
}
async function runToolLoop(opts) {
  const { llm, tools, executeTool, limits, budget: initialBudget, sink, heartbeatMs = HEARTBEAT_MS, steers, signal, noProgressRounds: configuredNoProgressRounds } = opts;
  const clamped = clampLimits(limits);
  const repeatWarnAt = Math.max(2, Math.floor(opts.repeatToolWarnAt ?? 5));
  const repeatStopAt = Math.max(repeatWarnAt + 1, Math.floor(opts.repeatToolStopAt ?? 30));
  const maxRounds = clamped.maxRounds;
  const maxToolCalls = clamped.maxToolCalls;
  const maxWallClockMs = clamped.maxWallClockMs;
  const usage = { ...initialBudget };
  const startTime = Date.now();
  const npr = configuredNoProgressRounds ?? LOOP_HEALTH.noProgressRounds;
  const noProgress = new NoProgressTracker(npr);
  let forcedVerifyRounds = 0;
  const maxVerifyForcedRounds = Math.max(0, Math.floor(opts.maxVerifyForcedRounds ?? 2));
  let lengthContinuations = 0;
  const maxLengthContinuations = Math.max(0, Math.floor(opts.maxLengthContinuations ?? 8));
  let emptyResponseRetries = 0;
  const maxEmptyResponseRetries = Math.max(0, Math.floor(opts.maxEmptyResponseRetries ?? 1));
  const longRunningTools = new Set(opts.longRunningTools ?? ["ask_user"]);
  const longRunningTimeoutMs = opts.longRunningTimeoutMs ?? 6e5;
  const normalSilentTimeoutMs = opts.silentTimeoutMs ?? 0;
  const silentWarnMs = LOOP_HEALTH.silentWarnMs;
  let finalText = "";
  let seq = 0;
  let contextOverBudgetWarned = false;
  let toolImagesSkippedWarned = false;
  let conversation = null;
  const repeatGuard = new RepeatGuard({ warnAt: repeatWarnAt, stopAt: repeatStopAt });
  const pendingCalls = [];
  const repeatNotes = /* @__PURE__ */ new Map();
  const silentState = { info: null };
  const MAX_TOOL_RESULT_IN_CONTEXT = DEFAULT_TOOL_OUTPUT_MAX_CHARS;
  const MAX_TOOL_IMAGES_PER_ROUND = 1;
  const MAX_TOOL_IMAGE_BYTES = 3e6;
  const emit = (type, data) => {
    sink({ seq: seq++, type, data, ts: Date.now() });
  };
  const abortController = new AbortController();
  let abortWaiter = null;
  const abortPromise = new Promise((_, reject) => {
    abortWaiter = { reject };
  });
  void abortPromise.catch(() => {
  });
  const waitAbort = () => abortPromise;
  const onExternalAbort = () => {
    abortController.abort();
    abortWaiter?.reject(new Error("loop-aborted"));
  };
  if (signal) {
    if (signal.aborted)
      onExternalAbort();
    else
      signal.addEventListener("abort", onExternalAbort, { once: true });
  }
  const blockedTools = new Set(opts.blockedTools ?? []);
  const waitForPause = async () => {
    if (!opts.pauseGate)
      return;
    await Promise.race([opts.pauseGate.wait(abortController.signal), waitAbort()]);
  };
  try {
    const advisedKeys = /* @__PURE__ */ new Set();
    let lastContextRatio = null;
    let roundRatio;
    for (let round = 0; round < maxRounds; round++) {
      await waitForPause();
      if (abortController.signal.aborted) {
        return {
          status: "aborted",
          reason: "\u5916\u90E8\u4E2D\u6B62\u4FE1\u53F7\u89E6\u53D1\uFF0C\u5DE5\u5177\u5FAA\u73AF\u88AB\u7EC8\u6B62",
          finalText,
          usage
        };
      }
      usage.wallClockMs = Date.now() - startTime;
      const budgetStop = budgetReason(usage, limits);
      if (budgetStop) {
        return {
          status: "budget",
          reason: budgetStop,
          finalText,
          usage
        };
      }
      usage.rounds = round + 1;
      const steerItems = steers.drain();
      let steerPrompt = "";
      if (steerItems.length > 0) {
        emit("steer", {
          items: steerItems.map((it) => ({
            id: it.id,
            text: it.text,
            kind: it.kind ?? "user",
            fromName: it.fromName
          }))
        });
        steerPrompt = `
\u7528\u6237\u5728\u4F60\u8FD0\u884C\u671F\u95F4\u63D2\u5165\u4E86\u4E0B\u9762\u7684\u8BF7\u6C42\uFF08\u628A\u5B83\u4EEC\u5F53\u4F5C\u672C\u8F6E\u65B0\u589E\u7684\u6307\u4EE4\u4E00\u5E76\u8003\u8651\uFF09\uFF1A
${steerItems.map((it) => `- ${it.text}`).join("\n")}
`;
      }
      let roundHadTextProgress = false;
      let roundHadToolProgress = false;
      let roundText = "";
      let roundReasoning = "";
      let roundReasoningSignature = "";
      let sawDone = false;
      let roundFinishReason;
      const reasoningFields = () => roundReasoning && roundReasoningSignature ? { reasoning: roundReasoning, reasoningSignature: roundReasoningSignature } : {};
      pendingCalls.length = 0;
      repeatNotes.clear();
      const roundToolCalls = [];
      if (!conversation) {
        conversation = opts.messages ? [...opts.messages] : [
          { role: "system", content: "\u4F60\u662F Loopsoar \u5E73\u53F0\u7684\u6267\u884C\u5F15\u64CE\uFF0C\u6309\u8BDA\u5B9E\u534F\u8BAE\u6267\u884C\u4EFB\u52A1\uFF0C\u5FC5\u8981\u65F6\u8C03\u7528\u5DE5\u5177\u3002" },
          { role: "user", content: "\u7EE7\u7EED\u6267\u884C\u4EFB\u52A1\u3002\u5982\u6709\u9700\u8981\u8C03\u7528\u5DE5\u5177\uFF0C\u8BF7\u76F4\u63A5\u7ED9\u51FA\u5DE5\u5177\u8C03\u7528\u6307\u4EE4\uFF1B\u5982\u5DF2\u5B8C\u6210\uFF0C\u8BF7\u8BF4\u660E\u5E76\u603B\u7ED3\u7ED3\u679C\u3002" }
        ];
      }
      if (steerPrompt) {
        conversation = [
          ...conversation,
          { role: "user", content: `\u3010\u8FD0\u884C\u4E2D\u63D2\u5165\u7684\u6307\u4EE4\u3011${steerPrompt}` }
        ];
      }
      roundRatio = void 0;
      let roundMessages = conversation ?? [];
      conversation = roundMessages;
      const toolList = tools().filter((tool) => !blockedTools.has(tool.name));
      if (opts.context && opts.context.windowTokens > 0) {
        const compression = compressForLoop(roundMessages, {
          contextWindowTokens: opts.context.windowTokens,
          ...opts.context.triggerRatio !== void 0 ? { triggerRatio: opts.context.triggerRatio } : {},
          ...opts.context.targetRatio !== void 0 ? { targetRatio: opts.context.targetRatio } : {},
          ...opts.context.keepRecent !== void 0 ? { keepRecent: opts.context.keepRecent } : {},
          ...opts.context.minKeepRecent !== void 0 ? { minKeepRecent: opts.context.minKeepRecent } : {},
          ...opts.context.summaryItemChars !== void 0 ? { summaryItemChars: opts.context.summaryItemChars } : {},
          toolsTokens: estimateToolsTokens(toolList)
        });
        if (compression.compressed) {
          roundMessages = compression.messages;
          conversation = roundMessages;
          emit("progress", {
            note: `${compression.summary}\uFF1B\u5269\u4F59\u7A97\u53E3\u7EA6 ${Math.max(0, Math.round((1 - compression.stats.ratio) * 100))}%`,
            compressed: true,
            dropped: compression.droppedCount,
            beforeTokens: compression.beforeTokens,
            afterTokens: compression.afterTokens,
            ...compression.stillOverBudget ? { stillOverBudget: true } : {}
          });
        }
        if (compression.stillOverBudget && !contextOverBudgetWarned) {
          contextOverBudgetWarned = true;
          emit("progress", {
            note: "\u4E0A\u4E0B\u6587\u4ECD\u8D85\u51FA\u6A21\u578B\u7A97\u53E3\uFF08\u538B\u7F29\u540E\u7EA6 " + compression.stats.usedTokens + " tokens / \u7A97\u53E3 " + compression.stats.windowTokens + "\uFF09\uFF1A\u5DE5\u5177\u7ED3\u679C\u53EF\u80FD\u88AB\u4E0A\u6E38\u622A\u65AD\uFF0C\u5EFA\u8BAE /compact \u6216\u65B0\u5EFA\u4F1A\u8BDD",
            contextOverBudget: true
          });
        }
        lastContextRatio = compression.stats.ratio;
        roundRatio = compression.stats.ratio;
        emit("progress", {
          context: {
            used: compression.stats.usedTokens,
            cap: compression.stats.windowTokens,
            pct: Math.min(100, Math.round(compression.stats.ratio * 100)),
            source: "estimated"
          }
        });
      }
      if (opts.advice && round === 0) {
        try {
          const contextRatio = roundRatio ?? lastContextRatio ?? void 0;
          const items = dedupeAdvice(await opts.advice({ round, ...contextRatio !== void 0 ? { contextRatio } : {} }) ?? [], advisedKeys);
          const fresh = items.slice(0, ADVICE_MAX_ITEMS);
          if (fresh.length > 0) {
            for (const item of fresh)
              advisedKeys.add(item.key);
            const text = renderAdvice(fresh);
            if (text) {
              roundMessages = [...roundMessages, { role: "user", content: text }];
              conversation = roundMessages;
              emit("progress", { note: `\u5C0F\u82BD\u63D0\u793A ${fresh.length} \u6761\uFF08\u53EF\u5FFD\u7565\uFF09`, advice: fresh });
            }
          }
        } catch (err) {
          opts.debug?.("advice-error", err instanceof Error ? err.message : String(err));
        }
      }
      const request = {
        messages: roundMessages,
        tools: toolList,
        // max_tokens 由模型能力推导（ChatService 注入 getMaxOutputTokens）；未配置时不传，
        // 交给上游默认。长度上限仍由 finish_reason=length 的同轮续写兜底（ADR-0045/0047）。
        maxTokens: opts.maxTokens,
        reasoningEffort: opts.reasoningEffort,
        signal: abortController.signal
      };
      const stream = llm.invoke(request)[Symbol.asyncIterator]();
      try {
        for (; ; ) {
          const step = await Promise.race([stream.next(), waitAbort()]);
          if (step.done)
            break;
          const chunk = step.value;
          if (abortController.signal.aborted) {
            return {
              status: "aborted",
              reason: "LLM \u8C03\u7528\u671F\u95F4\u6536\u5230\u5916\u90E8\u4E2D\u6B62\u4FE1\u53F7",
              finalText,
              usage
            };
          }
          switch (chunk.kind) {
            case "text": {
              const textContent2 = chunk.text ?? "";
              emit("chunk", { text: textContent2 });
              finalText += textContent2;
              roundText += textContent2;
              if (textContent2.trim().length > 0) {
                roundHadTextProgress = true;
              }
              break;
            }
            case "reasoning": {
              const reasoningText = chunk.text ?? "";
              if (reasoningText)
                roundReasoning += reasoningText;
              if (chunk.signature)
                roundReasoningSignature = chunk.signature;
              if (reasoningText)
                emit("reasoning", { text: reasoningText });
              break;
            }
            case "tool_call": {
              opts.debug?.("tool_call", chunk.toolCall?.name);
              const tc = chunk;
              pendingCalls.push({ id: tc.toolCall.id, name: tc.toolCall.name, args: tc.toolCall.args });
              if (chunk.tokens !== void 0)
                usage.totalTokens += chunk.tokens;
              emit("tool_start", { toolCallId: tc.toolCall.id, toolName: tc.toolCall.name, args: tc.toolCall.args });
              break;
            }
            case "usage": {
              usage.totalTokens += chunk.tokens ?? 0;
              if (chunk.inputTokens !== void 0)
                usage.inputTokens = (usage.inputTokens ?? 0) + chunk.inputTokens;
              if (chunk.outputTokens !== void 0)
                usage.outputTokens = (usage.outputTokens ?? 0) + chunk.outputTokens;
              if (chunk.inputTokens !== void 0 && chunk.inputTokens > 0 && opts.context && opts.context.windowTokens > 0) {
                lastContextRatio = chunk.inputTokens / opts.context.windowTokens;
                emit("progress", {
                  context: {
                    used: chunk.inputTokens,
                    cap: opts.context.windowTokens,
                    pct: Math.min(100, Math.round(chunk.inputTokens / opts.context.windowTokens * 100)),
                    source: "measured"
                  }
                });
              }
              break;
            }
            case "done": {
              sawDone = true;
              roundFinishReason = chunk.finishReason;
              break;
            }
            case "error": {
              const msg = chunk.message ?? "LLM \u6D41\u8FD4\u56DE\u672A\u77E5\u9519\u8BEF";
              emit("error", { message: msg, fatal: true });
              return {
                status: "error",
                reason: msg,
                finalText,
                usage
              };
            }
            default:
              break;
          }
        }
      } catch (llmErr) {
        if (abortController.signal.aborted) {
          return {
            status: "aborted",
            reason: "LLM \u8C03\u7528\u671F\u95F4\u6536\u5230\u5916\u90E8\u4E2D\u6B62\u4FE1\u53F7",
            finalText,
            usage
          };
        }
        const msg = llmErr instanceof Error ? llmErr.message : String(llmErr);
        emit("error", { message: msg, fatal: true });
        return {
          status: "error",
          reason: `LLM \u6D41\u8C03\u7528\u5F02\u5E38\uFF1A${msg}`,
          finalText,
          usage
        };
      } finally {
        void Promise.resolve(stream.return?.(void 0)).catch(() => {
        });
      }
      if (pendingCalls.length > 0) {
        await waitForPause();
        if (abortController.signal.aborted) {
          return { status: "aborted", reason: "\u5DE5\u5177\u5F00\u59CB\u524D\u6536\u5230\u5916\u90E8\u4E2D\u6B62\u4FE1\u53F7", finalText, usage };
        }
        const truncatedRound = (roundFinishReason === "length" || roundFinishReason === "max_tokens") && lengthContinuations < maxLengthContinuations;
        if (truncatedRound) {
          lengthContinuations += 1;
          emit("progress", {
            note: `\u5DE5\u5177\u8C03\u7528\u53C2\u6570\u88AB\u4E0A\u6E38\u957F\u5EA6\u4E0A\u9650\u622A\u65AD\uFF0C\u672C\u8F6E\u8C03\u7528\u5DF2\u4E22\u5F03\u5E76\u8981\u6C42\u91CD\u53D1\uFF08\u7B2C ${lengthContinuations}/${maxLengthContinuations} \u6B21\uFF09\u2026`
          });
        }
        const batch = await runToolBatch({
          calls: pendingCalls,
          signal: abortController.signal,
          maxParallel: Math.max(1, Math.floor(opts.maxParallelTools ?? 4)),
          isConcurrencySafe: (call) => {
            if (truncatedRound)
              return false;
            if (blockedTools.has(call.name) || longRunningTools.has(call.name))
              return false;
            try {
              return opts.toolConcurrency?.(call) === true;
            } catch {
              return false;
            }
          },
          preflight: (call) => {
            repeatNotes.set(call.id, repeatGuard.note(call.name, call.args));
            if (truncatedRound) {
              return { ok: false, content: "[\u672A\u6267\u884C] \u672C\u8F6E\u5DE5\u5177\u53C2\u6570\u88AB\u4E0A\u6E38\u957F\u5EA6\u4E0A\u9650\u622A\u65AD\uFF0C\u5DF2\u4E22\u5F03\uFF1B\u8BF7\u91CD\u65B0\u53D1\u8D77\u5B8C\u6574\u8C03\u7528\u3002", error: "truncated-args" };
            }
            if (blockedTools.has(call.name)) {
              return {
                ok: false,
                content: `[Loop \u9636\u6BB5] \u5DE5\u5177 ${call.name} \u6240\u5C5E\u9636\u6BB5\u5DF2\u5173\u95ED\uFF0C\u672C\u6B21\u8C03\u7528\u88AB\u62D2\u7EDD`,
                error: "loop-stage-denied"
              };
            }
            return { ok: true };
          },
          execute: async (call) => {
            const heartbeatInterval = setInterval(() => {
              if (!abortController.signal.aborted)
                emit("heartbeat", { silentMs: heartbeatMs });
            }, heartbeatMs);
            const isLongRunningTool = longRunningTools.has(call.name);
            const silentTimeoutMs = isLongRunningTool ? longRunningTimeoutMs : normalSilentTimeoutMs;
            let silentTimer;
            let warnTimer;
            try {
              const races = [
                executeTool.invoke(call).catch((err) => ({
                  ok: false,
                  content: "",
                  error: err instanceof Error ? err.message : String(err)
                })),
                waitAbort()
              ];
              if (silentTimeoutMs > 0) {
                races.push(new Promise((_, reject) => {
                  silentTimer = setTimeout(() => {
                    silentState.info = { tool: call.name, ms: silentTimeoutMs };
                    reject(new Error("\u9759\u9ED8\u8D85\u65F6\uFF1A\u5DE5\u5177\u6267\u884C\u8D85\u8FC7\u5B89\u5168\u9759\u9ED8\u65F6\u95F4"));
                  }, silentTimeoutMs);
                  silentTimer.unref?.();
                }));
              }
              warnTimer = setTimeout(() => {
                if (!abortController.signal.aborted) {
                  emit("heartbeat", { silentMs: silentTimeoutMs || silentWarnMs, slow: true, tool: call.name });
                }
              }, silentWarnMs);
              warnTimer.unref?.();
              return await Promise.race(races);
            } catch (err) {
              if (abortController.signal.aborted)
                return { ok: false, content: "", error: "\u5DF2\u505C\u6B62" };
              throw err;
            } finally {
              if (silentTimer)
                clearTimeout(silentTimer);
              if (warnTimer)
                clearTimeout(warnTimer);
              clearInterval(heartbeatInterval);
            }
          },
          onResult: (entry) => {
            if (!entry.executed)
              return;
            emit("tool", {
              toolCallId: entry.call.id,
              toolName: entry.call.name,
              args: entry.call.args,
              result: { ok: entry.result.ok, content: entry.result.content, error: entry.result.error }
            });
          }
        });
        if (abortController.signal.aborted) {
          for (const entry of batch.results) {
            if (!entry.executed) {
              emit("tool", {
                toolCallId: entry.call.id,
                toolName: entry.call.name,
                args: entry.call.args,
                result: { ok: false, content: "", error: "\u5DF2\u505C\u6B62" }
              });
            }
          }
          return { status: "aborted", reason: "\u5DE5\u5177\u6267\u884C\u671F\u95F4\u6536\u5230\u5916\u90E8\u4E2D\u6B62\u4FE1\u53F7", finalText, usage };
        }
        if (silentState.info) {
          emit("heartbeat", { silentMs: silentState.info.ms });
          return {
            status: "silent",
            // 归因必须用**实际生效**的那个超时（长等待工具走 longRunningTimeoutMs，报告成普通超时会误导排查）。
            reason: `\u5B89\u5168\u6A21\u5F0F\u89E6\u53D1\u6761\u4EF6\uFF1A\u5DE5\u5177\u6267\u884C\u9759\u9ED8\u8D85\u65F6\uFF08${silentState.info.tool} \u8D85\u8FC7 ${silentState.info.ms}ms\uFF09`,
            finalText,
            usage
          };
        }
        for (const entry of batch.results) {
          const call = entry.call;
          let toolResult = entry.result;
          if (entry.executed) {
            usage.toolCalls += 1;
            const note = repeatNotes.get(call.id);
            if (note?.stop) {
              emit("progress", { note: `\u5DE5\u5177 ${call.name} \u76F8\u540C\u53C2\u6570\u5DF2\u8C03\u7528 ${note.count} \u6B21\uFF0C\u89E6\u53D1\u9632\u5FAA\u73AF\u505C\u6B62` });
              return {
                status: "no-progress",
                reason: `\u5DE5\u5177 ${call.name} \u4EE5\u76F8\u540C\u53C2\u6570\u8FDE\u7EED\u8C03\u7528 ${note.count} \u6B21\uFF0C\u89E6\u53D1\u9632\u5FAA\u73AF\u505C\u6B62\u3002`,
                finalText,
                usage
              };
            }
            if (note?.warn && toolResult.ok) {
              toolResult = {
                ok: toolResult.ok,
                content: `${toolResult.content}
[\u9632\u5FAA\u73AF\u63D0\u793A] \u8BE5\u5DE5\u5177\u4E0E\u53C2\u6570\u5DF2\u91CD\u590D\u8C03\u7528\u7B2C ${note.count} \u6B21\uFF1B\u82E5\u7ED3\u679C\u6CA1\u6709\u53D8\u5316\uFF0C\u8BF7\u505C\u6B62\u91CD\u590D\u5E76\u76F4\u63A5\u7ED9\u51FA\u7ED3\u8BBA\u3002`,
                error: toolResult.error
              };
            }
            if (toolResult.ok)
              roundHadToolProgress = true;
          }
          roundToolCalls.push({
            id: call.id,
            name: call.name,
            args: call.args,
            result: {
              ok: toolResult.ok,
              content: toolResult.content,
              error: toolResult.error,
              ...toolResult.images ? { images: toolResult.images } : {}
            }
          });
        }
        if (usage.toolCalls >= maxToolCalls) {
          return { status: "budget", reason: `\u5DE5\u5177\u8C03\u7528\u5DF2\u8FBE\u4E0A\u9650 ${maxToolCalls}\u3002\u5DF2\u6536\u96C6\u4FE1\u606F\u3002`, finalText, usage };
        }
      }
      opts.debug?.("round done", { round, sawDone, tools: roundToolCalls.length, text: roundText.length, finishReason: roundFinishReason });
      if (roundToolCalls.length > 0) {
        const imageResults = roundToolCalls.flatMap((call) => call.result.ok ? call.result.images ?? [] : []).filter((img) => img.base64.length * 0.75 <= MAX_TOOL_IMAGE_BYTES);
        if (opts.toolImages === false && imageResults.length > 0 && !toolImagesSkippedWarned) {
          toolImagesSkippedWarned = true;
          emit("progress", {
            note: "\u5DE5\u5177\u4EA7\u751F\u4E86\u622A\u56FE/\u56FE\u7247\uFF0C\u4F46\u56FE\u7247\u672A\u53D1\u9001\uFF1A\u5F53\u524D\u6A21\u578B\u4E0D\u652F\u6301\u89C6\u89C9\uFF0C\u6216\u300C\u8BBE\u7F6E \xB7 \u901A\u7528 \u2192 \u56FE\u7247\u8F93\u5165\u300D\u5DF2\u5173\u95ED\u3002",
            imageSkipped: true
          });
        }
        const toolImages = opts.toolImages === false ? [] : imageResults.slice(0, MAX_TOOL_IMAGES_PER_ROUND);
        conversation = [
          ...conversation,
          {
            role: "assistant",
            content: roundText,
            ...reasoningFields(),
            tool_calls: roundToolCalls.map((call) => ({ id: call.id, name: call.name, args: call.args }))
          },
          ...roundToolCalls.map((call) => {
            const readable = (call.result.content ?? "").trim();
            const code = (call.result.error ?? "").trim();
            const raw = call.result.ok ? readable : `[\u5DE5\u5177\u5931\u8D25] ${readable || code || "\u672A\u77E5\u9519\u8BEF"}${code && !readable.includes(code) ? ` (${code})` : ""}`;
            let spillPath;
            if (raw.length > MAX_TOOL_RESULT_IN_CONTEXT && opts.spillToolResult) {
              try {
                spillPath = opts.spillToolResult({ toolCallId: call.id, toolName: call.name, text: raw }) ?? void 0;
              } catch {
                spillPath = void 0;
              }
            }
            const clipped = clipToolOutput(raw, {
              maxChars: MAX_TOOL_RESULT_IN_CONTEXT,
              ...spillPath ? { spillPath } : {}
            }).text;
            return { role: "tool", tool_call_id: call.id, content: clipped };
          }),
          ...toolImages.length > 0 ? [
            {
              role: "user",
              content: [
                { type: "text", text: "\u5DE5\u5177\u8FD4\u56DE\u4E86\u56FE\u7247\uFF0C\u5DF2\u9644\u5728\u4E0B\u65B9\uFF1B\u8BF7\u7ED3\u5408\u56FE\u7247\u7EE7\u7EED\u5224\u65AD\u3002" },
                ...toolImages.map((img) => ({ type: "image", mime: img.mime, base64: img.base64 }))
              ]
            }
          ] : []
        ];
      } else if (sawDone) {
        const lateSteers = steers.drain();
        if (lateSteers.length > 0) {
          emit("steer", {
            items: lateSteers.map((it) => ({
              id: it.id,
              text: it.text,
              kind: it.kind ?? "user",
              fromName: it.fromName
            }))
          });
          conversation = [
            ...conversation,
            { role: "assistant", content: roundText, ...reasoningFields() },
            {
              role: "user",
              content: `
\u3010\u8FD0\u884C\u4E2D\u63D2\u5165\u7684\u6307\u4EE4\u3011
\u7528\u6237\u5728\u4F60\u8FD0\u884C\u671F\u95F4\u63D2\u5165\u4E86\u4E0B\u9762\u7684\u8BF7\u6C42\uFF08\u628A\u5B83\u4EEC\u5F53\u4F5C\u672C\u8F6E\u65B0\u589E\u7684\u6307\u4EE4\u4E00\u5E76\u8003\u8651\uFF09\uFF1A
${lateSteers.map((it) => `- ${it.text}`).join("\n")}
`
            }
          ];
          continue;
        }
        if ((roundFinishReason === "length" || roundFinishReason === "max_tokens") && lengthContinuations < maxLengthContinuations) {
          lengthContinuations += 1;
          opts.debug?.("length continuation", {
            round,
            count: lengthContinuations,
            roundTextLen: roundText.length,
            finishReason: roundFinishReason
          });
          emit("progress", {
            note: `\u8F93\u51FA\u8FBE\u5230\u4E0A\u6E38\u957F\u5EA6\u4E0A\u9650\uFF0C\u81EA\u52A8\u7EED\u5199\uFF08\u7B2C ${lengthContinuations}/${maxLengthContinuations} \u6B21\uFF09\u2026`
          });
          conversation = [
            ...conversation,
            { role: "assistant", content: roundText, ...reasoningFields() },
            {
              role: "user",
              content: "\u8BF7\u7D27\u63A5\u4E0A\u6587\u7EE7\u7EED\u8F93\u51FA\u672A\u5B8C\u6210\u7684\u5185\u5BB9\uFF1A\u4E0D\u8981\u91CD\u590D\u5DF2\u5199\u5185\u5BB9\uFF0C\u4E0D\u8981\u91CD\u65B0\u5F00\u5934\uFF0C\u4E0D\u8981\u603B\u7ED3\u3002"
            }
          ];
          continue;
        }
        if (roundFinishReason === "length" || roundFinishReason === "max_tokens") {
          const marker = `

\uFF08\u8F93\u51FA\u56E0\u4E0A\u6E38\u957F\u5EA6\u4E0A\u9650\u4E2D\u65AD\uFF0C\u5DF2\u81EA\u52A8\u7EED\u5199 ${maxLengthContinuations} \u6B21\u4ECD\u672A\u7ED3\u675F\uFF09`;
          emit("progress", {
            note: `\u8F93\u51FA\u8FBE\u5230\u4E0A\u6E38\u957F\u5EA6\u4E0A\u9650\u4E14\u81EA\u52A8\u7EED\u5199\u6B21\u6570\u7528\u5C3D\uFF08${maxLengthContinuations} \u6B21\uFF09\uFF0C\u5DF2\u5728\u672B\u5C3E\u6807\u6CE8\u622A\u65AD\u539F\u56E0`
          });
          emit("chunk", { text: marker });
          finalText += marker;
        }
        if (roundFinishReason === "content_filter") {
          emit("progress", { note: "\u4E0A\u6E38\u5185\u5BB9\u5B89\u5168\u8FC7\u6EE4\u622A\u65AD\u4E86\u56DE\u590D\uFF08finish_reason=content_filter\uFF09" });
        }
        if (!roundText.trim() && roundToolCalls.length === 0 && emptyResponseRetries < maxEmptyResponseRetries) {
          emptyResponseRetries += 1;
          emit("progress", { note: "\u6A21\u578B\u672C\u8F6E\u6CA1\u6709\u8FD4\u56DE\u6B63\u6587\uFF0C\u6B63\u5728\u81EA\u52A8\u91CD\u8BD5\u4E00\u6B21\u2026" });
          conversation = [
            ...conversation,
            {
              role: "user",
              content: "\uFF08\u7CFB\u7EDF\u63D0\u793A\uFF09\u4F60\u4E0A\u4E00\u8F6E\u6CA1\u6709\u8F93\u51FA\u4EFB\u4F55\u6B63\u6587\uFF0C\u53EA\u8F93\u51FA\u4E86\u601D\u8003\u8FC7\u7A0B\u6216\u7A7A\u5185\u5BB9\u3002\u8BF7\u76F4\u63A5\u7ED9\u51FA\u9488\u5BF9\u7528\u6237\u6700\u8FD1\u95EE\u9898\u7684\u6700\u7EC8\u6B63\u6587\u56DE\u7B54\uFF0C\u4E0D\u8981\u53EA\u8F93\u51FA\u601D\u8003\u8FC7\u7A0B\uFF0C\u4E5F\u4E0D\u8981\u518D\u6B21\u8C03\u7528\u5DE5\u5177\u3002"
            }
          ];
          noProgress.progress();
          continue;
        }
        if (abortController.signal.aborted) {
          return {
            status: "aborted",
            reason: "LLM \u8C03\u7528\u671F\u95F4\u6536\u5230\u5916\u90E8\u4E2D\u6B62\u4FE1\u53F7",
            finalText,
            usage
          };
        }
        let verifyFailed = false;
        let verifyNote = "";
        if (opts.verifyRound) {
          try {
            const verdict2 = await opts.verifyRound({
              round: round + 1,
              finalText,
              usedAnyTool: usage.toolCalls > 0
            });
            verifyFailed = verdict2.ok === false;
            verifyNote = verdict2.note ?? "\u58F0\u79F0\u4E0E\u4E8B\u5B9E\u4E0D\u7B26";
          } catch (err) {
            emit("progress", {
              note: `\u58F0\u79F0\u6838\u9A8C\u5F02\u5E38\uFF08\u672C\u8F6E\u5DF2\u8DF3\u8FC7\uFF09\uFF1A${err instanceof Error ? err.message : String(err)}`
            });
          }
        }
        if (abortController.signal.aborted) {
          return {
            status: "aborted",
            reason: "LLM \u8C03\u7528\u671F\u95F4\u6536\u5230\u5916\u90E8\u4E2D\u6B62\u4FE1\u53F7",
            finalText,
            usage
          };
        }
        if (verifyFailed) {
          if (forcedVerifyRounds < maxVerifyForcedRounds) {
            forcedVerifyRounds += 1;
            emit("progress", {
              note: `\u58F0\u79F0\u6838\u9A8C\u672A\u901A\u8FC7\uFF08${verifyNote}\uFF09\uFF0C\u6CE8\u5165\u5F3A\u5236\u5DE5\u5177\u8F6E ${forcedVerifyRounds}/${maxVerifyForcedRounds}`,
              verify: true
            });
            conversation = [
              ...conversation,
              { role: "assistant", content: roundText, ...reasoningFields() },
              {
                role: "user",
                content: `\u58F0\u79F0\u6838\u9A8C\u672A\u901A\u8FC7\uFF1A${verifyNote}\uFF0C\u8BF7\u5148\u7528\u5DE5\u5177\u5B9E\u9645\u6838\u5B9E\u518D\u6536\u675F`
              }
            ];
            noProgress.progress();
            continue;
          }
          emit("progress", {
            note: `\u58F0\u79F0\u6838\u9A8C\u672A\u901A\u8FC7\uFF0C\u4F46\u5F3A\u5236\u5DE5\u5177\u8F6E\u5DF2\u8FBE\u4E0A\u9650\uFF08${maxVerifyForcedRounds}\uFF09\uFF0C\u6309\u73B0\u6709\u7ED3\u679C\u6536\u675F`
          });
        }
        emit("done", { finalText });
        return {
          status: "done",
          reason: verifyFailed ? `LLM \u8FD4\u56DE done\uFF0C\u4EFB\u52A1\u5B8C\u6210\uFF08\u58F0\u79F0\u6838\u9A8C\u672A\u901A\u8FC7\uFF0C\u5F3A\u5236\u5DE5\u5177\u8F6E\u5DF2\u8FBE\u4E0A\u9650 ${maxVerifyForcedRounds}\uFF09` : "LLM \u8FD4\u56DE done\uFF0C\u4EFB\u52A1\u5B8C\u6210",
          finalText,
          usage
        };
      }
      const hadProgressThisRound = roundHadTextProgress || roundHadToolProgress;
      if (hadProgressThisRound) {
        noProgress.progress();
      } else {
        noProgress.idle();
        if (noProgress.exceeded()) {
          emit("progress", { note: `\u8FDE\u7EED ${npr} \u8F6E\u65E0\u5B9E\u8D28\u8FDB\u5EA6\uFF0C\u89E6\u53D1\u5B89\u5168\u505C\u6B62` });
          return {
            status: "no-progress",
            reason: `\u8FDE\u7EED ${npr} \u8F6E\u65E0\u5B9E\u8D28\u8FDB\u5EA6\uFF08\u65E0\u6587\u672C\u8F93\u51FA\u6216\u5DE5\u5177\u7ED3\u679C\u53D8\u5316\uFF09\uFF0C\u89E6\u53D1\u5B89\u5168\u505C\u6B62\u3002\u5DF2\u6536\u96C6\u4FE1\u606F\u3002`,
            finalText,
            usage
          };
        }
      }
      usage.wallClockMs = Date.now() - startTime;
      if (usage.wallClockMs >= maxWallClockMs) {
        return {
          status: "budget",
          reason: `\u5899\u949F\u65F6\u95F4\u5DF2\u8FBE\u4E0A\u9650 ${maxWallClockMs} ms\u3002\u5DF2\u6536\u96C6\u4FE1\u606F\u3002`,
          finalText,
          usage
        };
      }
    }
    return {
      status: "budget",
      reason: `\u8F6E\u6B21\u5DF2\u8FBE\u4E0A\u9650 ${maxRounds}\u3002\u5DF2\u6536\u96C6\u4FE1\u606F\u3002`,
      finalText,
      usage
    };
  } catch (err) {
    if (abortController.signal.aborted) {
      return {
        status: "aborted",
        reason: "\u5916\u90E8\u4E2D\u6B62\u4FE1\u53F7\u89E6\u53D1\uFF0C\u5DE5\u5177\u5FAA\u73AF\u88AB\u7EC8\u6B62",
        finalText,
        usage
      };
    }
    const msg = err instanceof Error ? err.message : String(err);
    return {
      status: "error",
      reason: `\u5DE5\u5177\u5FAA\u73AF\u8FD0\u884C\u5F02\u5E38\uFF1A${msg}`,
      finalText,
      usage
    };
  } finally {
    if (signal)
      signal.removeEventListener("abort", onExternalAbort);
  }
}

// packages/core/dist/steerBus.js
var STEER_MAX_PENDING = 8;
var STEER_TEXT_MAX = 2e3;
var SteerBus = class {
  items = [];
  /**
   * 推入一条引导。同 id 覆盖（保留原位置，避免重试打乱顺序）；满 8 条拒绝新的 id。
   * 返回状态供上层映射成 ChatSteerResult.reason。
   */
  push(item) {
    const text = (item.text ?? "").trim().slice(0, STEER_TEXT_MAX);
    if (!text)
      return "empty";
    const existing = this.items.findIndex((it) => it.id === item.id);
    if (existing >= 0) {
      this.items[existing] = { ...this.items[existing], ...item, text };
      return "ok";
    }
    if (this.items.length >= STEER_MAX_PENDING)
      return "full";
    this.items.push({ ...item, text });
    return "ok";
  }
  /** 按 id 取走一条（UI 修改/撤销时确认该条尚未注入）；不存在返回 undefined。 */
  take(id) {
    const idx = this.items.findIndex((it) => it.id === id);
    if (idx < 0)
      return void 0;
    return this.items.splice(idx, 1)[0];
  }
  /** 取出并清空全部引导（轮次边界调用一次）。 */
  drain() {
    const result = this.items;
    this.items = [];
    return result;
  }
  /** 当前挂起引导快照（只读，监控/测试用）。 */
  list() {
    return [...this.items];
  }
  /** 当前队列长度。 */
  size() {
    return this.items.length;
  }
};

// packages/core/dist/llm/upstreamError.js
var MAX_RETRY_AFTER_MS = 15e3;
var MAX_429_RETRIES = 2;
function parseUpstreamError(status, body) {
  const raw = String(body ?? "").slice(0, 800);
  let type;
  let code;
  let message;
  const pick = (value) => {
    if (typeof value === "string" && value.trim())
      return value.trim();
    if (typeof value === "number")
      return String(value);
    return void 0;
  };
  try {
    const parsed = JSON.parse(raw);
    const errObj = parsed.error && typeof parsed.error === "object" ? parsed.error : null;
    type = pick(errObj?.type) ?? pick(parsed.type);
    code = pick(errObj?.code) ?? pick(parsed.code);
    message = pick(errObj?.message) ?? pick(parsed.message) ?? pick(parsed.detail);
  } catch {
  }
  if (type && /^(error|http|api_error)$/i.test(type))
    type = void 0;
  return {
    status,
    ...type ? { type } : {},
    ...code ? { code } : {},
    message: (message ?? raw).slice(0, 300) || `HTTP ${status}`,
    raw
  };
}
function classifyFatalUpstreamError(info) {
  const text = `${info.type ?? ""} ${info.code ?? ""} ${info.message} ${info.raw}`.toLowerCase();
  const has = (re) => re.test(text);
  if (has(/free models work in opencode|subscribe to opencode go to keep going/)) {
    return "OpenCode \u514D\u8D39\u989D\u5EA6\u5DF2\u7528\u5C3D\uFF1A\u8BF7\u7B49\u5F85\u989D\u5EA6\u91CD\u7F6E\uFF0C\u6216\u8BA2\u9605 OpenCode Go\uFF08opencode.ai/go\uFF09\u540E\u4F7F\u7528 Go \u6A21\u578B";
  }
  if (has(/freeusage|free usage|usage limit|usage_limit|quota|insufficient_quota|exceeded your current quota/)) {
    return "\u4E0A\u6E38\u989D\u5EA6\u5DF2\u7528\u5C3D\uFF08\u514D\u8D39\u989D\u5EA6\u6216\u8D26\u6237\u989D\u5EA6\uFF09\uFF1A\u8BF7\u7B49\u5F85\u989D\u5EA6\u91CD\u7F6E/\u5145\u503C\uFF0C\u6216\u5207\u6362\u5176\u5B83\u4F9B\u5E94\u5546\u4E0E\u6A21\u578B";
  }
  if (has(/insufficient account funds/)) {
    return "OpenCode \u6309\u91CF\u4ED8\u8D39\u4F59\u989D\u4E0D\u8DB3\uFF08Go \u8BA2\u9605\u989D\u5EA6\u4E0E\u6309\u91CF\u4ED8\u8D39\u4F59\u989D\u662F\u4E24\u4E2A\u8D26\u6237\uFF09\uFF1A\u6709 Go \u8BA2\u9605\u8BF7\u628A\u6D3B\u52A8\u4F9B\u5E94\u5546\u5207\u5230 opencode-go\uFF08https://opencode.ai/inference/go/openai/v1\uFF09\uFF1B\u5426\u5219\u9700\u5728 opencode.ai \u63A7\u5236\u53F0\u5145\u503C";
  }
  if (has(/insufficient|balance|余额|credit|funds|payment required|billing|arrears/)) {
    return "\u4E0A\u6E38\u8D26\u6237\u4F59\u989D\u4E0D\u8DB3\uFF1A\u8BF7\u5145\u503C\u6216\u5207\u6362\u5176\u5B83\u4F9B\u5E94\u5546";
  }
  if (has(/missing x-opencode-session|missingsessionid/)) {
    return "OpenCode Go \u8981\u6C42\u8BF7\u6C42\u5934 x-opencode-session\uFF1A\u8BF7\u4FDD\u7559\u5185\u7F6E\u9ED8\u8BA4\u8BF7\u6C42\u5934\uFF08\u8BBE\u7F6E \xB7 \u4F9B\u5E94\u5546 \u2192 \u8BF7\u6C42\u5934\u91CC\u7684 x-opencode-session: {{sessionId}}\uFF09\uFF0C\u4E0D\u8981\u5220\u9664";
  }
  if (has(/opencode go subscription is required|subscription is required to use go models|active opencode go subscription/)) {
    return "\u8BE5 API Key \u6240\u5728\u5DE5\u4F5C\u533A\u6CA1\u6709\u6709\u6548\u7684 OpenCode Go \u8BA2\u9605\uFF1A\u8BF7\u5728 opencode.ai/go \u8BA2\u9605\uFF0C\u5E76\u4F7F\u7528\u8BA2\u9605\u6240\u5728\u5DE5\u4F5C\u533A\u7684 Key\uFF1BGo \u4F9B\u5E94\u5546\u5730\u5740\u5E94\u4E3A https://opencode.ai/inference/go/openai/v1";
  }
  if (has(/model access is disabled/)) {
    return "\u8BE5 API Key \u662F Go \u8BA2\u9605 Key\uFF0C\u4E0D\u80FD\u7528\u4E8E\u6309\u91CF\u4ED8\u8D39\u7AEF\u70B9\uFF1A\u8BF7\u628A\u6D3B\u52A8\u4F9B\u5E94\u5546\u5207\u5230 opencode-go\uFF08https://opencode.ai/inference/go/openai/v1\uFF09\uFF1B\u6309\u91CF\u4ED8\u8D39\u9700\u5728 Console \u5145\u503C\u5E76\u4F7F\u7528 /inference/openai/v1";
  }
  if (has(/not available in your (country|region)|regionerror|unsupported_country|country_not_supported/)) {
    return "\u8BE5\u6A21\u578B\u5728\u5F53\u524D\u5730\u533A\u4E0D\u53EF\u7528\uFF08OpenCode \u514D\u8D39/\u8D21\u732E\u8005\u6A21\u578B\u6709\u5730\u533A\u9650\u5236\uFF0C\u6216\u63A7\u5236\u53F0 Settings \u203A Privacy \u7684 Regions \u672A\u653E\u5F00\uFF09\uFF1A\u8BF7\u6539\u7528\u5176\u4ED6\u6A21\u578B\uFF0C\u6216\u8C03\u6574\u63A7\u5236\u53F0\u533A\u57DF\u8BBE\u7F6E";
  }
  if (has(/only available from within opencode|free[- ]tier (chat )?models/)) {
    return "\u8BE5\u6A21\u578B\u662F OpenCode \u514D\u8D39\u6A21\u578B\uFF0C\u5B98\u65B9\u6587\u6863\u8BF4\u660E\u7B2C\u4E09\u65B9\u5BA2\u6237\u7AEF\u4F1A 403\uFF1A\u8BF7\u6539\u7528\u4ED8\u8D39\u6A21\u578B\uFF0C\u6216\u8BA2\u9605 OpenCode Go \u540E\u4F7F\u7528 Go \u6A21\u578B";
  }
  if (has(/subscription|not subscribed|plan required|upgrade|membership/)) {
    return "\u5F53\u524D\u4F9B\u5E94\u5546\u9700\u8981\u6709\u6548\u8BA2\u9605\uFF08\u6216\u5957\u9910\u4E0D\u542B\u8BE5\u6A21\u578B\uFF09\uFF1A\u8BF7\u8BA2\u9605/\u5347\u7EA7\u5957\u9910\uFF0C\u6216\u5207\u6362\u4F9B\u5E94\u5546";
  }
  if (has(/invalid_api_key|invalid api key|api key|authentication|unauthorized|unauthenticated|token expired|鉴权/)) {
    return "\u4E0A\u6E38\u9274\u6743\u5931\u8D25\uFF08API Key \u65E0\u6548\u6216\u5DF2\u8FC7\u671F\uFF09\uFF1A\u8BF7\u5728\u300C\u8BBE\u7F6E \xB7 \u4F9B\u5E94\u5546\u300D\u66F4\u65B0 Key";
  }
  if (info.status === 401) {
    return "\u4E0A\u6E38\u9274\u6743\u5931\u8D25\uFF08HTTP 401\uFF09\uFF1A\u8BF7\u5728\u300C\u8BBE\u7F6E \xB7 \u4F9B\u5E94\u5546\u300D\u68C0\u67E5 Key";
  }
  if (has(/permission_error|permission denied|forbidden|access denied|region|country/)) {
    return "\u4E0A\u6E38\u62D2\u7EDD\u8BBF\u95EE\uFF08\u6743\u9650\u4E0D\u8DB3/\u5730\u533A\u9650\u5236\uFF09\uFF1A\u8BF7\u68C0\u67E5\u8D26\u53F7\u6743\u9650\uFF0C\u6216\u5207\u6362\u4F9B\u5E94\u5546";
  }
  if (has(/model_not_found|does not exist|no such model|unknown model|invalid model/)) {
    return "\u4E0A\u6E38\u4E0D\u5B58\u5728\u8BE5\u6A21\u578B\uFF1A\u8BF7\u5728\u300C\u8BBE\u7F6E \xB7 \u4F9B\u5E94\u5546\u300D\u5207\u6362\u53EF\u7528\u6A21\u578B";
  }
  return null;
}
function parseRetryAfterMs(headers) {
  const raw = headers.get("retry-after");
  if (!raw)
    return void 0;
  const seconds = Number(raw.trim());
  if (!Number.isFinite(seconds) || seconds <= 0)
    return void 0;
  return Math.round(seconds * 1e3);
}
function humanizeWait(ms) {
  const seconds = Math.max(1, Math.round(ms / 1e3));
  if (seconds < 60)
    return `${seconds} \u79D2`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60)
    return `${minutes} \u5206\u949F`;
  const hours = Math.round(minutes / 60);
  if (hours < 48)
    return `${hours} \u5C0F\u65F6`;
  return `${Math.round(hours / 24)} \u5929`;
}

// packages/core/dist/llm/openai.js
var HOSTED_TOOL_NAMES = /* @__PURE__ */ new Set([
  "web_search",
  "web_search_preview",
  "file_search",
  "code_interpreter",
  "computer_use",
  "computer_use_preview",
  "image_generation",
  "mcp",
  "local_shell",
  "apply_patch"
]);
var WIRE_PREFIX = "ls_fn_";
function toWireToolName(name) {
  return HOSTED_TOOL_NAMES.has(name) ? WIRE_PREFIX + name : name;
}
function fromWireToolName(name) {
  return name.startsWith(WIRE_PREFIX) ? name.slice(WIRE_PREFIX.length) : name;
}
function friendlyHttpError(body) {
  return parseUpstreamError(0, body).message;
}
var RetryableError = class extends Error {
  retryAfterMs;
  maxAttempts;
  constructor(message, retryAfterMs, maxAttempts) {
    super(message);
    this.retryAfterMs = retryAfterMs;
    this.maxAttempts = maxAttempts;
    this.name = "RetryableError";
  }
};
var RETRYABLE_STATUS = /* @__PURE__ */ new Set([408, 429, 500, 502, 503, 504, 529]);
var DEFAULT_RETRY_BACKOFF = [1e3, 3e3, 7e3];
function safeParseArgs(raw) {
  if (!raw)
    return {};
  try {
    return JSON.parse(raw);
  } catch {
    return { _raw: raw };
  }
}
function toOpenAiContent(content) {
  if (typeof content === "string")
    return content;
  return content.map((part) => part.type === "text" ? { type: "text", text: part.text } : { type: "image_url", image_url: { url: `data:${part.mime};base64,${part.base64}` } });
}
function textContent(content) {
  if (typeof content === "string")
    return content;
  return content.filter((part) => part.type === "text").map((part) => part.text).join("\n");
}
function createOpenAiClient(opts) {
  const endpoint = `${opts.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const maxRetries = opts.maxRetries ?? 3;
  const hardTimeoutMs = opts.timeoutMs ?? 0;
  const idleTimeoutMs = opts.idleTimeoutMs ?? 12e4;
  const firstByteTimeoutMs = opts.firstByteTimeoutMs ?? 12e4;
  async function* invokeOnce(req) {
    const controller = new AbortController();
    let firstByteTimedOut = false;
    let idleTimedOut = false;
    let totalTimedOut = false;
    const firstByteTimer = setTimeout(() => {
      firstByteTimedOut = true;
      controller.abort();
    }, firstByteTimeoutMs);
    let idleTimer = null;
    const armIdleTimer = () => {
      if (idleTimer)
        clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        idleTimedOut = true;
        controller.abort();
      }, idleTimeoutMs);
      idleTimer.unref?.();
    };
    const totalTimer = hardTimeoutMs > 0 ? setTimeout(() => {
      totalTimedOut = true;
      controller.abort();
    }, hardTimeoutMs) : null;
    const onExternalAbort = () => controller.abort();
    if (req.signal) {
      if (req.signal.aborted)
        controller.abort();
      else
        req.signal.addEventListener("abort", onExternalAbort, { once: true });
    }
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          // 默认标识本客户端（多数服务商要求可识别的 UA；自定义 headers 可覆盖）
          "User-Agent": "Loopsoar/1.0",
          ...opts.apiKey ? { Authorization: `Bearer ${opts.apiKey}` } : {},
          ...opts.headers ?? {},
          ...opts.resolveHeaders?.() ?? {}
        },
        body: JSON.stringify({
          model: opts.model,
          messages: req.messages.map((m) => {
            if (m.role === "assistant" && m.tool_calls && m.tool_calls.length > 0) {
              return {
                role: "assistant",
                content: toOpenAiContent(m.content),
                tool_calls: m.tool_calls.map((call) => ({
                  id: call.id,
                  type: "function",
                  function: { name: toWireToolName(call.name), arguments: JSON.stringify(call.args ?? {}) }
                }))
              };
            }
            if (m.role === "tool") {
              return { role: "tool", tool_call_id: m.tool_call_id, content: textContent(m.content) };
            }
            return { role: m.role, content: toOpenAiContent(m.content) };
          }),
          stream: true,
          ...req.tools && req.tools.length > 0 ? {
            tools: req.tools.map((t) => ({
              type: "function",
              function: { name: toWireToolName(t.name), description: t.description, parameters: t.parameters }
            }))
          } : {},
          ...req.maxTokens ? { max_tokens: req.maxTokens } : {},
          ...req.reasoningEffort ? { reasoning_effort: req.reasoningEffort } : {}
        }),
        signal: controller.signal
      });
      clearTimeout(firstByteTimer);
      if (!res.ok) {
        const bodyText = (await res.text()).slice(0, 800);
        const info = parseUpstreamError(res.status, bodyText);
        const fatal = classifyFatalUpstreamError(info);
        if (fatal) {
          yield { kind: "error", message: `${fatal}\uFF08HTTP ${res.status}\uFF1A${info.message}\uFF09` };
          return;
        }
        if (RETRYABLE_STATUS.has(res.status)) {
          const retryAfterMs = parseRetryAfterMs(res.headers);
          if (res.status === 429) {
            if (retryAfterMs !== void 0 && retryAfterMs > MAX_RETRY_AFTER_MS) {
              yield {
                kind: "error",
                message: `\u4E0A\u6E38\u9650\u6D41\uFF0C\u7EA6 ${humanizeWait(retryAfterMs)} \u540E\u53EF\u91CD\u8BD5\uFF08HTTP 429\uFF1A${info.message}\uFF09`
              };
              return;
            }
            throw new RetryableError(`HTTP ${res.status}: ${info.message}`, retryAfterMs ?? 800, MAX_429_RETRIES);
          }
          const capped = retryAfterMs !== void 0 ? Math.min(retryAfterMs, 6e4) : void 0;
          throw new RetryableError(`HTTP ${res.status}: ${info.message}`, capped ?? 1e3);
        }
        yield { kind: "error", message: `HTTP ${res.status}: ${friendlyHttpError(bodyText)}` };
        return;
      }
      const contentType = res.headers.get("content-type") ?? "";
      if (!res.body || contentType.includes("application/json")) {
        const data = await res.json();
        const choice = data.choices?.[0] ?? {};
        const msg = choice.message ?? {};
        const reasoningText = msg.reasoning_content ?? msg.reasoning;
        if (reasoningText)
          yield { kind: "reasoning", text: reasoningText };
        if (msg.content)
          yield { kind: "text", text: msg.content };
        for (const tc of msg.tool_calls ?? []) {
          yield {
            kind: "tool_call",
            toolCall: {
              id: tc.id ?? `call_${Math.random().toString(36).slice(2, 10)}`,
              name: fromWireToolName(tc.function?.name ?? ""),
              args: safeParseArgs(tc.function?.arguments)
            }
          };
        }
        if (data.usage?.total_tokens) {
          yield {
            kind: "usage",
            tokens: data.usage.total_tokens,
            ...data.usage.prompt_tokens !== void 0 ? { inputTokens: data.usage.prompt_tokens } : {},
            ...data.usage.completion_tokens !== void 0 ? { outputTokens: data.usage.completion_tokens } : {}
          };
        }
        yield choice.finish_reason ? { kind: "done", finishReason: choice.finish_reason } : { kind: "done" };
        return;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      const toolCalls = /* @__PURE__ */ new Map();
      let usageTokens;
      let usageInput;
      let usageOutput;
      let finishReason;
      let buffer = "";
      const flushToolCalls = function* () {
        for (const cur of toolCalls.values()) {
          if (!cur.name)
            continue;
          yield {
            kind: "tool_call",
            toolCall: {
              id: cur.id || `call_${Math.random().toString(36).slice(2, 10)}`,
              name: fromWireToolName(cur.name),
              args: safeParseArgs(cur.args)
            }
          };
        }
        if (usageTokens !== void 0) {
          yield {
            kind: "usage",
            tokens: usageTokens,
            ...usageInput !== void 0 ? { inputTokens: usageInput } : {},
            ...usageOutput !== void 0 ? { outputTokens: usageOutput } : {}
          };
        }
        yield finishReason ? { kind: "done", finishReason } : { kind: "done" };
      };
      const handleLine = function* (line) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("data:"))
          return false;
        const payload = trimmed.slice(5).trim();
        if (!payload)
          return false;
        if (payload === "[DONE]")
          return true;
        let obj;
        try {
          obj = JSON.parse(payload);
        } catch {
          return false;
        }
        if (obj.error) {
          const msg = typeof obj.error === "string" ? obj.error : obj.error.message ?? JSON.stringify(obj.error);
          yield { kind: "error", message: `\u4E0A\u6E38\u6D41\u5185\u9519\u8BEF\uFF1A${msg}` };
          return false;
        }
        const choice = obj.choices?.[0];
        const delta = choice?.delta ?? {};
        const deltaReasoning = delta.reasoning_content ?? delta.reasoning;
        if (deltaReasoning)
          yield { kind: "reasoning", text: deltaReasoning };
        if (delta.content)
          yield { kind: "text", text: delta.content };
        for (const tc of delta.tool_calls ?? []) {
          const key = tc.index ?? 0;
          const cur = toolCalls.get(key) ?? { id: "", name: "", args: "" };
          if (tc.id)
            cur.id = tc.id;
          if (tc.function?.name)
            cur.name += tc.function.name;
          if (tc.function?.arguments)
            cur.args += tc.function.arguments;
          toolCalls.set(key, cur);
        }
        if (choice?.finish_reason)
          finishReason = choice.finish_reason;
        if (obj.usage?.total_tokens !== void 0) {
          usageTokens = obj.usage.total_tokens;
          usageInput = obj.usage.prompt_tokens;
          usageOutput = obj.usage.completion_tokens;
        }
        return false;
      };
      try {
        for (; ; ) {
          armIdleTimer();
          const { value, done: done2 } = await reader.read();
          if (done2)
            break;
          buffer += decoder.decode(value, { stream: true });
          let nlIndex;
          while ((nlIndex = buffer.indexOf("\n")) >= 0) {
            const line = buffer.slice(0, nlIndex);
            buffer = buffer.slice(nlIndex + 1);
            if (yield* handleLine(line)) {
              yield* flushToolCalls();
              return;
            }
          }
        }
      } catch (err) {
        if (req.signal?.aborted)
          throw err;
        if (idleTimedOut) {
          yield {
            kind: "error",
            message: `\u4E0A\u6E38\u7A7A\u95F2\u8D85\u65F6\uFF1A${Math.round(idleTimeoutMs / 1e3)}s \u672A\u6536\u5230\u4EFB\u4F55\u65B0\u6570\u636E\uFF08\u5DF2\u8F93\u51FA\u5185\u5BB9\u5DF2\u4FDD\u7559\uFF09`
          };
          return;
        }
        if (firstByteTimedOut) {
          yield {
            kind: "error",
            message: `\u4E0A\u6E38\u9996\u5305\u8D85\u65F6\uFF1A${Math.round(firstByteTimeoutMs / 1e3)}s \u672A\u8FD4\u56DE\u54CD\u5E94\u6570\u636E\uFF08\u5DF2\u8F93\u51FA\u5185\u5BB9\u5DF2\u4FDD\u7559\uFF09`
          };
          return;
        }
        if (totalTimedOut) {
          yield {
            kind: "error",
            message: `\u8BF7\u6C42\u8D85\u8FC7\u786C\u8D85\u65F6 ${Math.round(hardTimeoutMs / 1e3)}s\uFF08\u5DF2\u8F93\u51FA\u5185\u5BB9\u5DF2\u4FDD\u7559\uFF09`
          };
          return;
        }
        throw err;
      }
      buffer += decoder.decode();
      for (const line of buffer.split("\n")) {
        if (yield* handleLine(line))
          break;
      }
      yield* flushToolCalls();
    } finally {
      clearTimeout(firstByteTimer);
      if (idleTimer)
        clearTimeout(idleTimer);
      if (totalTimer)
        clearTimeout(totalTimer);
      req.signal?.removeEventListener("abort", onExternalAbort);
    }
  }
  return {
    invoke(req) {
      return async function* () {
        for (let attempt = 0; attempt <= maxRetries; attempt++) {
          let emitted = false;
          try {
            for await (const chunk of invokeOnce(req)) {
              emitted = true;
              yield chunk;
            }
            return;
          } catch (err) {
            if (req.signal?.aborted)
              throw err;
            if (emitted)
              throw err;
            const errText = err instanceof Error ? `${err.message} ${String(err.cause ?? "")}` : String(err);
            const networkRetryable = /fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|socket hang up|network/i.test(errText);
            const retryErr = err instanceof RetryableError ? err : null;
            const retryable = retryErr !== null || networkRetryable;
            const retryLimit = retryErr && retryErr.maxAttempts !== void 0 ? Math.min(maxRetries, retryErr.maxAttempts) : maxRetries;
            if (!retryable || attempt >= retryLimit) {
              yield {
                kind: "error",
                message: `LLM \u8C03\u7528\u5931\u8D25\uFF08\u91CD\u8BD5 ${attempt} \u6B21\u540E\u653E\u5F03\uFF09\uFF1A${err instanceof Error ? err.message : String(err)}`
              };
              return;
            }
            const waitMs = retryErr?.retryAfterMs || DEFAULT_RETRY_BACKOFF[Math.min(attempt, DEFAULT_RETRY_BACKOFF.length - 1)];
            await new Promise((resolve) => {
              const done2 = () => {
                clearTimeout(timer);
                req.signal?.removeEventListener("abort", done2);
                resolve();
              };
              const timer = setTimeout(done2, waitMs);
              req.signal?.addEventListener("abort", done2, { once: true });
            });
            if (req.signal?.aborted)
              throw new DOMException("Aborted", "AbortError");
          }
        }
      }();
    }
  };
}

// packages/core/dist/llm/anthropic.js
function anthropicFinishReason(stopReason) {
  return stopReason === "max_tokens" ? "length" : stopReason;
}
function effortToBudget(effort) {
  const map = { minimal: 1024, low: 2048, medium: 4096, high: 8192, xhigh: 16384 };
  return map[effort.toLowerCase()] ?? 4096;
}
var RetryableHttpError = class extends Error {
  retryAfterMs;
  maxAttempts;
  constructor(message, retryAfterMs, maxAttempts = 2) {
    super(message);
    this.retryAfterMs = retryAfterMs;
    this.maxAttempts = maxAttempts;
    this.name = "RetryableHttpError";
  }
};
function textOf(content) {
  if (typeof content === "string")
    return content;
  return content.filter((part) => part.type === "text").map((part) => part.text).join("\n");
}
function anthropicContent(content) {
  if (typeof content === "string")
    return [{ type: "text", text: content }];
  return content.map((part) => part.type === "text" ? { type: "text", text: part.text } : { type: "image", source: { type: "base64", media_type: part.mime, data: part.base64 } });
}
function toAnthropicMessages(messages) {
  const systemParts = [];
  const out = [];
  for (const msg of messages) {
    if (msg.role === "system") {
      systemParts.push(textOf(msg.content));
      continue;
    }
    if (msg.role === "tool") {
      out.push({
        role: "user",
        content: [{ type: "tool_result", tool_use_id: msg.tool_call_id ?? "unknown", content: textOf(msg.content) }]
      });
      continue;
    }
    const thinkingBlocks = msg.role === "assistant" && msg.reasoning && msg.reasoningSignature ? [{ type: "thinking", thinking: msg.reasoning, signature: msg.reasoningSignature }] : [];
    if (msg.role === "assistant" && msg.tool_calls && msg.tool_calls.length > 0) {
      out.push({
        role: "assistant",
        content: [
          ...thinkingBlocks,
          ...textOf(msg.content) ? [{ type: "text", text: textOf(msg.content) }] : [],
          ...msg.tool_calls.map((call) => ({ type: "tool_use", id: call.id, name: call.name, input: call.args ?? {} }))
        ]
      });
      continue;
    }
    out.push({ role: msg.role, content: [...thinkingBlocks, ...anthropicContent(msg.content)] });
  }
  return { system: systemParts.join("\n\n"), messages: out };
}
function createAnthropicClient(opts) {
  const endpoint = `${opts.baseUrl.replace(/\/+$/, "")}/messages`;
  const hardTimeoutMs = opts.timeoutMs ?? 0;
  const idleTimeoutMs = opts.idleTimeoutMs ?? 12e4;
  const firstByteTimeoutMs = opts.firstByteTimeoutMs ?? 12e4;
  const maxRetries = opts.maxRetries ?? 2;
  async function* invokeOnce(req) {
    const controller = new AbortController();
    let firstByteTimedOut = false;
    let idleTimedOut = false;
    let totalTimedOut = false;
    const firstByteTimer = setTimeout(() => {
      firstByteTimedOut = true;
      controller.abort();
    }, firstByteTimeoutMs);
    let idleTimer = null;
    const armIdleTimer = () => {
      if (idleTimer)
        clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        idleTimedOut = true;
        controller.abort();
      }, idleTimeoutMs);
      idleTimer.unref?.();
    };
    const totalTimer = hardTimeoutMs > 0 ? setTimeout(() => {
      totalTimedOut = true;
      controller.abort();
    }, hardTimeoutMs) : null;
    const onExternalAbort = () => controller.abort();
    if (req.signal) {
      if (req.signal.aborted)
        controller.abort();
      else
        req.signal.addEventListener("abort", onExternalAbort, { once: true });
    }
    try {
      const { system, messages } = toAnthropicMessages(req.messages);
      const maxTokens = req.maxTokens && req.maxTokens > 0 ? Math.floor(req.maxTokens) : 4096;
      const requestedBudget = req.reasoningEffort ? effortToBudget(req.reasoningEffort) : 0;
      const thinkingBudget = requestedBudget > 0 ? Math.min(requestedBudget, Math.max(0, maxTokens - 1024)) : 0;
      const body = {
        model: opts.model,
        max_tokens: maxTokens,
        messages,
        stream: true,
        ...system ? { system } : {},
        ...req.tools && req.tools.length > 0 ? {
          tools: req.tools.map((t) => ({
            name: t.name,
            description: t.description,
            input_schema: t.parameters ?? { type: "object", properties: {} }
          }))
        } : {},
        ...thinkingBudget >= 1024 ? { thinking: { type: "enabled", budget_tokens: thinkingBudget } } : {}
      };
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": opts.apiKey,
          "anthropic-version": "2023-06-01",
          "User-Agent": "Loopsoar/1.0",
          ...opts.headers ?? {},
          ...opts.resolveHeaders?.() ?? {}
        },
        body: JSON.stringify(body),
        signal: controller.signal
      });
      clearTimeout(firstByteTimer);
      if (!res.ok) {
        const bodyText = (await res.text()).slice(0, 800);
        const info = parseUpstreamError(res.status, bodyText);
        const fatal = classifyFatalUpstreamError(info);
        if (fatal) {
          yield { kind: "error", message: `${fatal}\uFF08HTTP ${res.status}\uFF1A${info.message}\uFF09` };
          yield { kind: "done" };
          return;
        }
        if (res.status === 429 || res.status === 529) {
          const retryAfterMs = parseRetryAfterMs(res.headers);
          if (res.status === 429) {
            if (retryAfterMs !== void 0 && retryAfterMs > MAX_RETRY_AFTER_MS) {
              yield {
                kind: "error",
                message: `\u4E0A\u6E38\u9650\u6D41\uFF0C\u7EA6 ${humanizeWait(retryAfterMs)} \u540E\u53EF\u91CD\u8BD5\uFF08HTTP 429\uFF1A${info.message}\uFF09`
              };
              yield { kind: "done" };
              return;
            }
            throw new RetryableHttpError(`HTTP 429: ${info.message}`, retryAfterMs, MAX_429_RETRIES);
          }
          throw new RetryableHttpError(`HTTP ${res.status}: ${info.message}`, retryAfterMs !== void 0 ? Math.min(retryAfterMs, 6e4) : void 0);
        }
        yield { kind: "error", message: `HTTP ${res.status}: ${info.message}` };
        yield { kind: "done" };
        return;
      }
      const contentType = res.headers.get("content-type") ?? "";
      if (!res.body || contentType.includes("application/json")) {
        const data = await res.json();
        for (const block2 of data.content ?? []) {
          if (block2.type === "text" && block2.text)
            yield { kind: "text", text: block2.text };
          else if (block2.type === "tool_use")
            yield { kind: "tool_call", toolCall: { id: block2.id ?? `call-${Date.now()}`, name: block2.name ?? "", args: block2.input ?? {} } };
        }
        const tokens = (data.usage?.input_tokens ?? 0) + (data.usage?.output_tokens ?? 0);
        if (tokens) {
          yield {
            kind: "usage",
            tokens,
            inputTokens: data.usage?.input_tokens ?? 0,
            outputTokens: data.usage?.output_tokens ?? 0
          };
        }
        yield { kind: "done", ...data.stop_reason ? { finishReason: anthropicFinishReason(data.stop_reason) } : {} };
        return;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let done2 = false;
      let inputTokens = 0;
      let outputTokens = 0;
      let stopReason;
      const toolBlocks = /* @__PURE__ */ new Map();
      const handleEvent = function* (data) {
        let evt;
        try {
          evt = JSON.parse(data);
        } catch {
          return;
        }
        switch (evt.type) {
          case "message_start":
            inputTokens = evt.message?.usage?.input_tokens ?? 0;
            break;
          case "content_block_start":
            if (evt.content_block?.type === "tool_use" && typeof evt.index === "number") {
              toolBlocks.set(evt.index, { id: evt.content_block.id ?? `call-${evt.index}`, name: evt.content_block.name ?? "", json: "" });
            }
            break;
          case "content_block_delta":
            if (evt.delta?.type === "text_delta" && evt.delta.text)
              yield { kind: "text", text: evt.delta.text };
            else if (evt.delta?.type === "thinking_delta" && evt.delta.thinking)
              yield { kind: "reasoning", text: evt.delta.thinking };
            else if (evt.delta?.type === "signature_delta" && evt.delta.signature) {
              yield { kind: "reasoning", text: "", signature: evt.delta.signature };
            } else if (evt.delta?.type === "input_json_delta" && typeof evt.index === "number") {
              const block2 = toolBlocks.get(evt.index);
              if (block2)
                block2.json += evt.delta.partial_json ?? "";
            }
            break;
          case "content_block_stop":
            if (typeof evt.index === "number" && toolBlocks.has(evt.index)) {
              const block2 = toolBlocks.get(evt.index);
              toolBlocks.delete(evt.index);
              let args = {};
              try {
                args = block2.json ? JSON.parse(block2.json) : {};
              } catch {
                args = { _raw: block2.json };
              }
              yield { kind: "tool_call", toolCall: { id: block2.id, name: block2.name, args } };
            }
            break;
          case "message_delta":
            outputTokens += evt.usage?.output_tokens ?? 0;
            if (evt.delta?.stop_reason)
              stopReason = evt.delta.stop_reason;
            break;
          case "message_stop":
            done2 = true;
            break;
          case "error":
            yield { kind: "error", message: `Anthropic \u9519\u8BEF\uFF1A${evt.error?.message ?? "\u672A\u77E5"}` };
            done2 = true;
            break;
          default:
            break;
        }
      };
      const emitEvent = function* (rawEvent) {
        for (const rawLine of rawEvent.split("\n")) {
          const line = rawLine.trim();
          if (!line.startsWith("data:"))
            continue;
          const data = line.slice(5).trim();
          if (!data || data === "[DONE]")
            continue;
          yield* handleEvent(data);
          if (done2)
            return;
        }
      };
      const drainEvents = function* () {
        for (; ; ) {
          const crlf = buffer.indexOf("\r\n\r\n");
          const lf = buffer.indexOf("\n\n");
          let sep = -1;
          let sepLen = 0;
          if (crlf >= 0 && (lf < 0 || crlf < lf)) {
            sep = crlf;
            sepLen = 4;
          } else if (lf >= 0) {
            sep = lf;
            sepLen = 2;
          }
          if (sep < 0)
            return;
          const rawEvent = buffer.slice(0, sep);
          buffer = buffer.slice(sep + sepLen);
          yield* emitEvent(rawEvent);
          if (done2)
            return;
        }
      };
      try {
        while (!done2) {
          armIdleTimer();
          const { value, done: readerDone } = await reader.read();
          if (readerDone)
            break;
          buffer += decoder.decode(value, { stream: true });
          yield* drainEvents();
        }
        buffer += decoder.decode();
        yield* drainEvents();
        if (!done2 && buffer.trim()) {
          const trailing = buffer;
          buffer = "";
          yield* emitEvent(trailing);
        }
        const totalTokens = inputTokens + outputTokens;
        if (totalTokens > 0)
          yield { kind: "usage", tokens: totalTokens, inputTokens, outputTokens };
        yield stopReason ? { kind: "done", finishReason: anthropicFinishReason(stopReason) } : { kind: "done" };
      } catch (err) {
        if (req.signal?.aborted)
          throw err;
        if (idleTimedOut) {
          yield {
            kind: "error",
            message: `\u4E0A\u6E38\u7A7A\u95F2\u8D85\u65F6\uFF1A${Math.round(idleTimeoutMs / 1e3)}s \u672A\u6536\u5230\u4EFB\u4F55\u65B0\u6570\u636E\uFF08\u5DF2\u8F93\u51FA\u5185\u5BB9\u5DF2\u4FDD\u7559\uFF09`
          };
          yield { kind: "done" };
          return;
        }
        if (firstByteTimedOut) {
          yield {
            kind: "error",
            message: `\u4E0A\u6E38\u9996\u5305\u8D85\u65F6\uFF1A${Math.round(firstByteTimeoutMs / 1e3)}s \u672A\u8FD4\u56DE\u54CD\u5E94\u6570\u636E\uFF08\u5DF2\u8F93\u51FA\u5185\u5BB9\u5DF2\u4FDD\u7559\uFF09`
          };
          yield { kind: "done" };
          return;
        }
        if (totalTimedOut) {
          yield { kind: "error", message: `\u8BF7\u6C42\u8D85\u8FC7\u786C\u8D85\u65F6 ${Math.round(hardTimeoutMs / 1e3)}s\uFF08\u5DF2\u8F93\u51FA\u5185\u5BB9\u5DF2\u4FDD\u7559\uFF09` };
          yield { kind: "done" };
          return;
        }
        const message = err instanceof Error ? err.message : String(err);
        yield { kind: "error", message };
        yield { kind: "done" };
      } finally {
        clearTimeout(firstByteTimer);
        if (idleTimer)
          clearTimeout(idleTimer);
        if (totalTimer)
          clearTimeout(totalTimer);
        req.signal?.removeEventListener("abort", onExternalAbort);
      }
    } catch (err) {
      throw err;
    } finally {
      clearTimeout(firstByteTimer);
      if (idleTimer)
        clearTimeout(idleTimer);
      if (totalTimer)
        clearTimeout(totalTimer);
      req.signal?.removeEventListener("abort", onExternalAbort);
    }
  }
  function sleepWithAbort(ms, signal) {
    return new Promise((resolve) => {
      const done2 = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", done2);
        resolve();
      };
      const timer = setTimeout(done2, ms);
      signal?.addEventListener("abort", done2, { once: true });
    });
  }
  return {
    invoke(req) {
      const self = {
        async *[Symbol.asyncIterator]() {
          for (let attempt = 0; ; attempt += 1) {
            if (req.signal?.aborted)
              throw new DOMException("Aborted", "AbortError");
            try {
              for await (const chunk of invokeOnce(req))
                yield chunk;
              return;
            } catch (err) {
              if (req.signal?.aborted)
                throw err;
              if (!(err instanceof RetryableHttpError))
                throw err;
              const limit = Math.max(0, Math.min(maxRetries, err.maxAttempts));
              if (attempt >= limit) {
                yield { kind: "error", message: `\u4E0A\u6E38\u9519\u8BEF\uFF08\u91CD\u8BD5 ${attempt} \u6B21\u540E\u653E\u5F03\uFF09\uFF1A${err.message}` };
                return;
              }
              await sleepWithAbort(err.retryAfterMs ?? 1e3 * (attempt + 1), req.signal);
              if (req.signal?.aborted)
                throw new DOMException("Aborted", "AbortError");
            }
          }
        }
      };
      return self;
    }
  };
}
function inferApiFormat(baseUrl) {
  return /anthropic|claude/i.test(baseUrl) ? "anthropic" : "openai";
}

// packages/core/dist/platform/errors.js
var LoopsoarNotImplementedError = class _LoopsoarNotImplementedError extends Error {
  constructor(message) {
    super(message);
    this.name = "LoopsoarNotImplementedError";
    Object.setPrototypeOf(this, _LoopsoarNotImplementedError.prototype);
  }
};

// packages/core/dist/platform/node.js
var fs = __toESM(require("node:fs/promises"), 1);
var import_node_path = require("node:path");
var import_node_child_process = require("node:child_process");
var import_promises = require("node:dns/promises");
var http = __toESM(require("node:http"), 1);
var https = __toESM(require("node:https"), 1);

// packages/core/dist/net/ssrf.js
var SSRF_ERROR_PREFIX = "SSRF \u62E6\u622A\uFF1A";
var SsrfBlockedError = class extends Error {
  constructor(message) {
    super(`${SSRF_ERROR_PREFIX}${message}`);
    this.name = "SsrfBlockedError";
  }
};
function block(message) {
  throw new SsrfBlockedError(message);
}
function stripBrackets(host) {
  const text = host.trim();
  return text.startsWith("[") && text.endsWith("]") ? text.slice(1, -1) : text;
}
function parseIpv4(raw) {
  const text = stripBrackets(raw);
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (!m)
    return null;
  const parts = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  if (parts.some((part) => part > 255))
    return null;
  return (parts[0] << 24 | parts[1] << 16 | parts[2] << 8 | parts[3]) >>> 0;
}
function parseIpv6(raw) {
  let text = stripBrackets(raw).toLowerCase();
  const zone = text.indexOf("%");
  if (zone >= 0)
    text = text.slice(0, zone);
  if (!text.includes(":"))
    return null;
  const halves = text.split("::");
  if (halves.length > 2)
    return null;
  const parseGroups = (part) => {
    if (part === "")
      return [];
    const segments = part.split(":");
    const out = [];
    for (let i = 0; i < segments.length; i += 1) {
      const seg = segments[i];
      if (seg === "")
        return null;
      if (i === segments.length - 1 && seg.includes(".")) {
        const v4 = parseIpv4(seg);
        if (v4 === null)
          return null;
        out.push(v4 >>> 16 & 65535, v4 & 65535);
        continue;
      }
      if (!/^[0-9a-f]{1,4}$/.test(seg))
        return null;
      out.push(parseInt(seg, 16));
    }
    return out;
  };
  const head = parseGroups(halves[0]);
  if (head === null)
    return null;
  if (halves.length === 1)
    return head.length === 8 ? head : null;
  const tail = parseGroups(halves[1]);
  if (tail === null)
    return null;
  const zeros = 8 - head.length - tail.length;
  if (zeros < 1)
    return null;
  return [...head, ...new Array(zeros).fill(0), ...tail];
}
function ipv4ToString(value) {
  return `${value >>> 24 & 255}.${value >>> 16 & 255}.${value >>> 8 & 255}.${value & 255}`;
}
function ipv6ToString(groups) {
  if (groups.every((g) => g === 0))
    return "::";
  let bestStart = -1;
  let bestLen = 0;
  for (let i = 0; i < groups.length; ) {
    if (groups[i] !== 0) {
      i += 1;
      continue;
    }
    let j = i;
    while (j < groups.length && groups[j] === 0)
      j += 1;
    if (j - i >= 2 && j - i > bestLen) {
      bestStart = i;
      bestLen = j - i;
    }
    i = j;
  }
  const hex = groups.map((g) => g.toString(16));
  if (bestStart < 0)
    return hex.join(":");
  const left = hex.slice(0, bestStart).join(":");
  const right = hex.slice(bestStart + bestLen).join(":");
  return `${left}::${right}`;
}
function mappedIpv4(groups) {
  for (let i = 0; i < 5; i += 1)
    if (groups[i] !== 0)
      return null;
  if (groups[5] !== 65535)
    return null;
  return ipv4ToString((groups[6] << 16 | groups[7]) >>> 0);
}
function compatIpv4(groups) {
  for (let i = 0; i < 6; i += 1)
    if (groups[i] !== 0)
      return null;
  if (groups[6] === 0 && groups[7] <= 1)
    return null;
  return ipv4ToString((groups[6] << 16 | groups[7]) >>> 0);
}
function isIpLiteral(host) {
  const text = String(host ?? "").trim();
  if (!text)
    return false;
  return parseIpv4(text) !== null || text.includes(":") && parseIpv6(text) !== null;
}
function normalizeIpLiteral(host) {
  const v4 = parseIpv4(host);
  if (v4 !== null)
    return ipv4ToString(v4);
  const groups = parseIpv6(host);
  if (groups !== null)
    return ipv6ToString(groups);
  return null;
}
function ipv6RangeBaseGroups(range) {
  const base = range.base;
  const groups = new Array(8).fill(0);
  if (range.prefix <= 32) {
    groups[0] = base[0] ?? 0;
    groups[1] = base[1] ?? 0;
    return groups;
  }
  const value = BigInt(base[0] ?? 0) << 64n | BigInt(base[1] ?? 0);
  for (let i = 0; i < 8; i += 1) {
    groups[i] = Number(value >> BigInt(112 - i * 16) & 0xffffn);
  }
  return groups;
}
function ipv6Matches(groups, range) {
  const baseGroups = ipv6RangeBaseGroups(range);
  let remaining = range.prefix;
  for (let i = 0; i < 8 && remaining > 0; i += 1) {
    const bits = Math.min(16, remaining);
    const mask2 = bits >= 16 ? 65535 : 65535 << 16 - bits & 65535;
    if ((groups[i] & mask2) !== (baseGroups[i] & mask2))
      return false;
    remaining -= bits;
  }
  return true;
}
function ipv4Matches(value, ranges) {
  for (const range of ranges) {
    if (range.v !== 4)
      continue;
    const base = range.base;
    const baseValue = (base[0] << 24 | base[1] << 16 | base[2] << 8 | base[3]) >>> 0;
    const mask2 = range.prefix <= 0 ? 0 : 4294967295 << 32 - range.prefix >>> 0;
    if ((value & mask2) === (baseValue & mask2))
      return true;
  }
  return false;
}
function isExtraReservedIpv4(value) {
  const top = value >>> 28 & 15;
  return top === 14 || top === 15;
}
function isPrivateOrReservedIp(ip, ranges = PRIVATE_NET_RANGES) {
  const text = String(ip ?? "").trim();
  if (!text)
    return true;
  const v4 = parseIpv4(text);
  if (v4 !== null)
    return ipv4Matches(v4, ranges) || isExtraReservedIpv4(v4);
  const groups = parseIpv6(text);
  if (groups === null)
    return true;
  if (groups.every((g) => g === 0))
    return true;
  const mapped = mappedIpv4(groups);
  if (mapped !== null) {
    const mappedValue = parseIpv4(mapped);
    return ipv4Matches(mappedValue, ranges) || isExtraReservedIpv4(mappedValue);
  }
  const compat = compatIpv4(groups);
  if (compat !== null) {
    const compatValue = parseIpv4(compat);
    return ipv4Matches(compatValue, ranges) || isExtraReservedIpv4(compatValue);
  }
  for (const range of ranges) {
    if (range.v !== 6)
      continue;
    if (ipv6Matches(groups, range))
      return true;
  }
  return false;
}
function isLoopbackIp(ip) {
  const text = String(ip ?? "").trim();
  const v4 = parseIpv4(text);
  if (v4 !== null)
    return v4 >>> 24 === 127;
  const groups = parseIpv6(text);
  if (groups === null)
    return false;
  if (groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1)
    return true;
  const mapped = mappedIpv4(groups);
  if (mapped !== null)
    return parseIpv4(mapped) >>> 24 === 127;
  const compat = compatIpv4(groups);
  if (compat !== null)
    return parseIpv4(compat) >>> 24 === 127;
  return false;
}
var BLOCKED_HOSTNAMES = new Set(SSRF_BLOCKED_HOSTNAMES);
var ALLOWED_PORTS = new Set(SSRF_ALLOWED_PORTS);
function normalizeHostname(host) {
  const text = String(host ?? "").trim().toLowerCase();
  return text.replace(/\.+$/, "");
}
function isLoopbackHostname(host) {
  const normalized = normalizeHostname(host);
  return normalized === "localhost" || normalized.endsWith(".localhost");
}
function isBlockedHostname(host) {
  const raw = String(host ?? "").trim();
  if (!raw)
    return true;
  if (isIpLiteral(raw))
    return false;
  const normalized = normalizeHostname(raw);
  if (!normalized)
    return true;
  if (normalized === "localhost" || normalized.endsWith(".localhost"))
    return true;
  if (normalized === "local" || normalized.endsWith(".local"))
    return true;
  if (BLOCKED_HOSTNAMES.has(normalized))
    return true;
  if (!normalized.includes("."))
    return true;
  return false;
}
function isAllowedPort(port) {
  return ALLOWED_PORTS.has(port);
}
function effectivePort(url) {
  if (url.port)
    return Number(url.port);
  return url.protocol === "https:" ? 443 : 80;
}
function assertPublicHttpUrl(rawUrl, opts = {}) {
  const allowLoopback = opts.allowLoopback === true;
  const raw = String(rawUrl ?? "");
  let url;
  try {
    url = new URL(raw);
  } catch {
    block(`\u65E0\u6CD5\u89E3\u6790 URL\uFF08${raw.slice(0, 200) || "\u7A7A"}\uFF09`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    block(`\u4EC5\u5141\u8BB8 http/https \u534F\u8BAE\uFF08\u5F53\u524D ${url.protocol}\uFF09`);
  }
  if (url.username || url.password) {
    block("URL \u4E0D\u5141\u8BB8\u643A\u5E26\u7528\u6237\u540D/\u5BC6\u7801\uFF08userinfo\uFF09");
  }
  const host = url.hostname;
  if (!host)
    block("URL \u7F3A\u5C11\u4E3B\u673A\u540D");
  let loopbackTarget = false;
  if (isIpLiteral(host)) {
    if (isLoopbackIp(host)) {
      loopbackTarget = true;
      if (!allowLoopback)
        block(`\u62D2\u7EDD\u8BBF\u95EE\u56DE\u73AF\u5730\u5740 ${host}`);
    } else if (isPrivateOrReservedIp(host)) {
      block(`\u62D2\u7EDD\u8BBF\u95EE\u79C1\u7F51/\u4FDD\u7559\u5730\u5740 ${host}`);
    }
  } else if (isLoopbackHostname(host)) {
    loopbackTarget = true;
    if (!allowLoopback)
      block(`\u62D2\u7EDD\u8BBF\u95EE\u56DE\u73AF\u4E3B\u673A\u540D ${host}`);
  } else if (isBlockedHostname(host)) {
    block(`\u62D2\u7EDD\u8BBF\u95EE\u5185\u90E8\u4E3B\u673A\u540D ${host}`);
  }
  if (!loopbackTarget || !allowLoopback) {
    const port = effectivePort(url);
    if (!isAllowedPort(port)) {
      block(`\u7AEF\u53E3 ${port} \u4E0D\u5728\u5141\u8BB8\u8303\u56F4\uFF08${SSRF_ALLOWED_PORTS.join(" / ")}\uFF09`);
    }
  }
  return url;
}
async function assertPublicUrlWithDns(rawUrl, resolveIps, opts = {}) {
  const allowLoopback = opts.allowLoopback === true;
  const url = assertPublicHttpUrl(rawUrl, opts);
  const host = url.hostname;
  if (isIpLiteral(host)) {
    const literal = normalizeIpLiteral(host);
    if (literal === null)
      block(`\u65E0\u6CD5\u8BC6\u522B\u7684\u4E3B\u673A\u5730\u5740 ${host}`);
    return { url, ips: [literal] };
  }
  let resolved = [];
  try {
    const list = await resolveIps(host);
    if (Array.isArray(list)) {
      resolved = list.map((item) => String(item ?? "").trim()).filter((item) => item.length > 0);
    }
  } catch {
    resolved = [];
  }
  if (resolved.length === 0)
    block(`\u65E0\u6CD5\u89E3\u6790\u4E3B\u673A\u540D ${host}`);
  const normalizedIps = [];
  for (const ip of resolved) {
    if (!isIpLiteral(ip))
      block(`DNS \u8FD4\u56DE\u4E86\u975E\u6CD5\u5730\u5740\uFF08${String(ip).slice(0, 100)}\uFF09`);
    const normalized = normalizeIpLiteral(ip);
    if (isLoopbackIp(normalized)) {
      if (!allowLoopback)
        block(`\u4E3B\u673A\u540D ${host} \u89E3\u6790\u5230\u56DE\u73AF\u5730\u5740 ${normalized}`);
    } else if (isPrivateOrReservedIp(normalized)) {
      block(`\u4E3B\u673A\u540D ${host} \u89E3\u6790\u5230\u79C1\u7F51/\u4FDD\u7559\u5730\u5740 ${normalized}`);
    }
    normalizedIps.push(normalized);
  }
  return { url, ips: normalizedIps };
}

// packages/core/dist/platform/node.js
var nodePathPort = {
  resolve: (...parts) => (0, import_node_path.resolve)(...parts),
  isAbsolute: (p) => (0, import_node_path.isAbsolute)(p),
  dirname: (p) => (0, import_node_path.dirname)(p),
  join: (...parts) => (0, import_node_path.join)(...parts)
};
var NodeFsAdapter = class {
  async readFileUtf8(p) {
    return await fs.readFile(p, { encoding: "utf-8" });
  }
  async writeFileUtf8(p, data) {
    await fs.mkdir((0, import_node_path.dirname)(p), { recursive: true }).catch(() => {
    });
    await fs.writeFile(p, data, { encoding: "utf-8" });
  }
  async readDir(p) {
    try {
      return await fs.readdir(p, { withFileTypes: false });
    } catch {
      return [];
    }
  }
  async stat(p) {
    const s = await fs.stat(p);
    return { size: s.size, mtimeMs: s.mtimeMs };
  }
  async exists(p) {
    try {
      await fs.access(p);
      return true;
    } catch {
      return false;
    }
  }
  resolve(p) {
    return (0, import_node_path.resolve)(p);
  }
  isInside(root, p) {
    const r = (0, import_node_path.resolve)(root);
    const t = (0, import_node_path.resolve)(p);
    return t === r || t.startsWith(r + (r.endsWith("/") || r.endsWith("\\") ? "" : "/")) || t.startsWith(r + "\\");
  }
};
var NodeProcessAdapter = class {
  async run(cmd, args, opts) {
    return new Promise((resolve) => {
      let stdoutAcc = "";
      let stderrAcc = "";
      let stdoutBytes = 0;
      let stderrBytes = 0;
      const stdoutDecoder = new TextDecoder("utf-8");
      const stderrDecoder = new TextDecoder("utf-8");
      let settled = false;
      const maxBytes = opts.maxBytes ?? 8388608;
      const child = (0, import_node_child_process.execFile)(cmd, args, {
        cwd: opts.cwd,
        timeout: opts.timeoutMs ?? 3e4,
        maxBuffer: 64 * 1024 * 1024,
        // 内部缓冲放大；输出截断由 data 监听器按 maxBytes 完成（避免 maxBuffer 超限杀进程）
        killSignal: "SIGTERM"
      });
      let killTimer;
      let forceKillTimer;
      const clearTimers = () => {
        if (killTimer)
          clearTimeout(killTimer);
        if (forceKillTimer)
          clearTimeout(forceKillTimer);
        killTimer = void 0;
        forceKillTimer = void 0;
      };
      const finish = (result) => {
        if (settled)
          return;
        settled = true;
        clearTimers();
        resolve(result);
      };
      child.stdout?.on("data", (chunk) => {
        const bytes = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
        const room = maxBytes - stdoutBytes;
        if (room <= 0)
          return;
        const slice = bytes.length <= room ? bytes : bytes.subarray(0, room);
        stdoutBytes += slice.length;
        stdoutAcc += stdoutDecoder.decode(slice, { stream: true });
      });
      child.stderr?.on("data", (chunk) => {
        const bytes = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
        const room = maxBytes - stderrBytes;
        if (room <= 0)
          return;
        const slice = bytes.length <= room ? bytes : bytes.subarray(0, room);
        stderrBytes += slice.length;
        stderrAcc += stderrDecoder.decode(slice, { stream: true });
      });
      child.on("close", (code, signal) => {
        stdoutAcc += stdoutDecoder.decode();
        stderrAcc += stderrDecoder.decode();
        finish({
          code: typeof code === "number" ? code : null,
          stdout: stdoutAcc,
          stderr: stderrAcc,
          timedOut: signal !== null || child.killed
        });
      });
      child.on("error", (err) => {
        finish({
          code: null,
          stdout: stdoutAcc,
          stderr: stderrAcc + (err.message ? `
[\u6267\u884C\u9519\u8BEF] ${err.message}` : ""),
          timedOut: false
        });
      });
      if (opts.timeoutMs && opts.timeoutMs > 0) {
        killTimer = setTimeout(() => {
          if (!child.killed) {
            child.kill("SIGTERM");
            forceKillTimer = setTimeout(() => {
              try {
                child.kill("SIGKILL");
              } catch {
              }
            }, 1e3);
          }
        }, opts.timeoutMs);
        killTimer.unref?.();
      }
    });
  }
};
var NodeSqliteAdapter = class {
  async open(_path) {
    throw new LoopsoarNotImplementedError("sqlite \u4E8E P4 \u5F15\u5165 better-sqlite3 \u540E\u5B9E\u73B0");
  }
};
function isRedirectStatus(status) {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}
function hasHeader(headers, name) {
  if (!headers)
    return false;
  const lower = name.toLowerCase();
  return Object.keys(headers).some((key) => key.toLowerCase() === lower);
}
function normalizeHeaders(headers) {
  const out = {};
  for (const [key, value] of Object.entries(headers)) {
    if (value === void 0)
      continue;
    out[key.toLowerCase()] = Array.isArray(value) ? value.join(", ") : String(value);
  }
  return out;
}
function normalizeNetError(err) {
  const e = err;
  const code = typeof e?.code === "string" ? e.code : "";
  const message = e instanceof Error ? e.message : String(err);
  if (message === "LOOPSOAR_TIMEOUT")
    return new Error("\u7F51\u7EDC\u8BF7\u6C42\u8D85\u65F6");
  if (code === "ETIMEDOUT" || code === "ESOCKETTIMEDOUT")
    return new Error("\u7F51\u7EDC\u8BF7\u6C42\u8D85\u65F6");
  if (code === "ENOTFOUND" || code === "EAI_AGAIN")
    return new Error("DNS \u89E3\u6790\u5931\u8D25\uFF08\u76EE\u6807\u4E3B\u673A\u4E0D\u5B58\u5728\uFF09");
  if (code === "ECONNREFUSED")
    return new Error("\u8FDE\u63A5\u88AB\u62D2\u7EDD\uFF08\u76EE\u6807\u7AEF\u53E3\u672A\u76D1\u542C\uFF09");
  if (code === "ECONNRESET")
    return new Error("\u8FDE\u63A5\u88AB\u91CD\u7F6E");
  if (code === "EHOSTUNREACH" || code === "ENETUNREACH")
    return new Error("\u76EE\u6807\u7F51\u7EDC\u4E0D\u53EF\u8FBE");
  if (/CERT|TLS|SSL|EPROTO/i.test(code) || /certificate|self.signed|altnames|SSL|TLS/i.test(message)) {
    return new Error(`TLS \u8BC1\u4E66\u6821\u9A8C\u5931\u8D25\uFF08${message}\uFF09`);
  }
  return new Error(`\u7F51\u7EDC\u8BF7\u6C42\u5931\u8D25\uFF1A${message}`);
}
var NodeNetAdapter = class {
  async resolveIps(host) {
    try {
      const result = await (0, import_promises.lookup)(host, { all: true });
      const seen = /* @__PURE__ */ new Set();
      const out = [];
      for (const entry of result) {
        const address = typeof entry === "string" ? entry : entry?.address;
        if (!address || seen.has(address))
          continue;
        seen.add(address);
        out.push(address);
      }
      return out;
    } catch {
      return [];
    }
  }
  /** 抓取文本（历史接口）：直接委托 request，保证与 DNS 钉扎抓取走同一条安全路径。 */
  async fetchText(url, opts) {
    const response = await this.request({
      url,
      method: "GET",
      headers: opts.headers,
      timeoutMs: opts.timeoutMs,
      maxChars: opts.maxChars,
      maxRedirects: opts.maxRedirects
    });
    return { status: response.status, finalUrl: response.finalUrl, text: response.text };
  }
  async request(opts) {
    const timeoutMs = opts.timeoutMs && opts.timeoutMs > 0 ? opts.timeoutMs : 3e4;
    const maxRedirects = opts.maxRedirects ?? MAX_REDIRECTS;
    const maxChars = opts.maxChars && opts.maxChars > 0 ? opts.maxChars : 1e6;
    const deadline = Date.now() + timeoutMs;
    let currentUrl = opts.url;
    let method = opts.method ?? "GET";
    let body = opts.body;
    let redirects = 0;
    while (true) {
      const { url, ips } = await assertPublicUrlWithDns(currentUrl, (host) => this.resolveIps(host), {
        allowLoopback: opts.allowLoopback === true
      });
      if (ips.length === 0)
        throw new Error("SSRF \u62E6\u622A\uFF1A\u76EE\u6807\u4E3B\u673A\u6CA1\u6709\u53EF\u7528 IP");
      const response = await this.requestWithFallback(url, ips, method, body, opts.headers, maxChars, deadline);
      const location = response.headers["location"];
      if (isRedirectStatus(response.status) && location) {
        if (redirects >= maxRedirects) {
          throw new Error(`\u7F51\u7EDC\u8BF7\u6C42\u5931\u8D25\uFF1A\u91CD\u5B9A\u5411\u8D85\u8FC7\u6700\u5927\u6B21\u6570 ${maxRedirects}`);
        }
        redirects += 1;
        const nextUrl = new URL(location, url);
        if (method === "POST" && (response.status === 301 || response.status === 302 || response.status === 303)) {
          method = "GET";
          body = void 0;
        }
        currentUrl = nextUrl.toString();
        continue;
      }
      return {
        status: response.status,
        finalUrl: url.toString(),
        text: response.text,
        headers: response.headers
      };
    }
  }
  /**
   * 依次尝试 DNS 解析出的多个 IP（仍全部是已校验 IP，不会重新解析）。
   * 为什么需要：localhost 常同时解析出 ::1 与 127.0.0.1，而本地服务往往只监听其中一个；
   * 公网双栈主机在无 IPv6 网络下也会出现首个地址不可达。
   */
  async requestWithFallback(url, ips, method, body, extraHeaders, maxChars, deadline) {
    let lastError;
    for (const ip of ips) {
      if (Date.now() >= deadline)
        break;
      try {
        return await this.requestPinned(url, ip, method, body, extraHeaders, maxChars, deadline);
      } catch (err) {
        lastError = err;
      }
    }
    throw lastError instanceof Error ? lastError : new Error("\u7F51\u7EDC\u8BF7\u6C42\u5931\u8D25\uFF1A\u76EE\u6807\u5730\u5740\u5168\u90E8\u4E0D\u53EF\u8FBE");
  }
  /** 单跳请求：TCP 连 pinnedIp，Host/servername 保持原主机名。 */
  requestPinned(url, pinnedIp, method, body, extraHeaders, maxChars, deadline) {
    return new Promise((resolve, reject) => {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        reject(new Error("\u7F51\u7EDC\u8BF7\u6C42\u8D85\u65F6"));
        return;
      }
      const isHttps = url.protocol === "https:";
      const transport = isHttps ? https : http;
      const port = url.port ? Number(url.port) : isHttps ? 443 : 80;
      const headers = {
        "user-agent": "Loopsoar-S4/1.0",
        accept: "text/html,application/json,text/plain,*/*",
        ...extraHeaders ?? {},
        // 关键：连接打到 IP，但 Host 头保持原主机名（虚拟主机路由 + 证书校验语义不变）
        host: url.host
      };
      if (body !== void 0) {
        headers["content-length"] = Buffer.byteLength(body, "utf8");
        if (!hasHeader(extraHeaders, "content-type"))
          headers["content-type"] = "application/json; charset=utf-8";
      }
      const options = {
        host: pinnedIp,
        port,
        method,
        path: `${url.pathname || "/"}${url.search}`,
        headers,
        agent: false
      };
      if (isHttps && !isIpLiteral(url.hostname)) {
        options.servername = url.hostname;
      }
      let settled = false;
      const finish = (result) => {
        if (settled)
          return;
        settled = true;
        resolve(result);
      };
      const fail2 = (err) => {
        if (settled)
          return;
        settled = true;
        reject(normalizeNetError(err));
      };
      const req = transport.request(options, (res) => {
        const chunks = [];
        let collected = 0;
        const decoder = new TextDecoder("utf-8");
        const status = res.statusCode ?? 0;
        const headersOut = normalizeHeaders(res.headers);
        const finishBody = () => {
          chunks.push(decoder.decode());
          finish({ status, headers: headersOut, text: chunks.join("") });
        };
        res.on("data", (chunk) => {
          if (settled)
            return;
          const piece = decoder.decode(chunk, { stream: true });
          const room = maxChars - collected;
          if (room <= 0) {
            finishBody();
            res.destroy();
            return;
          }
          if (piece.length <= room) {
            chunks.push(piece);
            collected += piece.length;
            return;
          }
          chunks.push(piece.slice(0, room));
          collected = maxChars;
          finishBody();
          res.destroy();
        });
        res.on("end", finishBody);
        res.on("error", (err) => {
          if (!settled)
            fail2(err);
        });
      });
      req.on("error", fail2);
      req.setTimeout(Math.max(1, remaining), () => {
        req.destroy(new Error("LOOPSOAR_TIMEOUT"));
      });
      if (body !== void 0)
        req.write(body);
      req.end();
    });
  }
};
var NodeEmbedAdapter = class {
  baseUrl;
  constructor(opts) {
    this.baseUrl = opts?.baseUrl ?? "http://127.0.0.1:8991";
  }
  async embed(texts) {
    try {
      const resp = await fetch(`${this.baseUrl}/v1/embeddings`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Accept": "application/json" },
        body: JSON.stringify({ input: texts })
      });
      if (!resp.ok) {
        throw new LoopsoarNotImplementedError("llama-server \u672A\u8FD0\u884C");
      }
      const json = await resp.json();
      const embeddings = [];
      if (Array.isArray(json.data)) {
        for (const item of json.data) {
          embeddings.push(Array.isArray(item?.embedding) ? item.embedding : []);
        }
      }
      if (embeddings.length === 0 && texts.length > 0) {
        throw new LoopsoarNotImplementedError("llama-server \u672A\u8FD0\u884C");
      }
      return embeddings;
    } catch (err) {
      if (err instanceof LoopsoarNotImplementedError)
        throw err;
      throw new LoopsoarNotImplementedError("llama-server \u672A\u8FD0\u884C");
    }
  }
};
function createNodePlatform(opts) {
  return {
    fs: new NodeFsAdapter(),
    process: new NodeProcessAdapter(),
    sqlite: new NodeSqliteAdapter(),
    net: new NodeNetAdapter(),
    embed: new NodeEmbedAdapter({ baseUrl: opts?.embedBaseUrl })
  };
}

// packages/core/dist/tools/jsonSchema.js
var EMPTY_TOOL_PARAMETERS = {
  type: "object",
  properties: {},
  additionalProperties: false
};
var MAX_DEPTH = 32;
function readDef(schema) {
  if (!schema || typeof schema !== "object" && typeof schema !== "function")
    return null;
  try {
    const def = schema._def;
    return def !== null && typeof def === "object" ? def : null;
  } catch {
    return null;
  }
}
function isZodLike(value) {
  return typeof value === "object" && value !== null;
}
function warn(ctx, path22, typeName, reason) {
  ctx.warnings.push({ path: path22, typeName, reason });
}
function fallbackObject(ctx, path22, typeName, reason) {
  warn(ctx, path22, typeName, reason);
  return { type: "object" };
}
function readLengthValue(raw) {
  if (!raw || typeof raw.value !== "number" || !Number.isFinite(raw.value))
    return null;
  return raw.value;
}
function readShape(def, path22, ctx) {
  const raw = def.shape;
  if (typeof raw === "function") {
    try {
      const shape = raw();
      if (shape && typeof shape === "object")
        return shape;
      warn(ctx, path22, "ZodObject", "shape() \u672A\u8FD4\u56DE\u5BF9\u8C61\uFF0Cproperties \u7F6E\u7A7A");
      return {};
    } catch (err) {
      warn(ctx, path22, "ZodObject", `shape() \u629B\u9519\uFF08\u5DF2\u7F6E\u7A7A properties\uFF09\uFF1A${err instanceof Error ? err.message : String(err)}`);
      return {};
    }
  }
  if (raw && typeof raw === "object")
    return raw;
  warn(ctx, path22, "ZodObject", "\u7F3A\u5C11 shape\uFF0Cproperties \u7F6E\u7A7A");
  return {};
}
function isRequiredSchema(schema, depth = 0) {
  if (depth > MAX_DEPTH)
    return true;
  const def = readDef(schema);
  const typeName = typeof def?.typeName === "string" ? def.typeName : "unknown";
  if (typeName === "ZodOptional" || typeName === "ZodDefault")
    return false;
  if (typeName === "ZodNullable" || typeName === "ZodEffects") {
    const inner = isZodLike(def?.innerType) ? def.innerType : isZodLike(def?.schema) ? def.schema : null;
    return inner ? isRequiredSchema(inner, depth + 1) : true;
  }
  return true;
}
function convertString(def) {
  const node = { type: "string" };
  let minLength = null;
  let maxLength = null;
  const checks = Array.isArray(def.checks) ? def.checks : [];
  for (const check of checks) {
    const kind = typeof check?.kind === "string" ? check.kind : "";
    const value = typeof check?.value === "number" ? check.value : null;
    switch (kind) {
      case "min":
        if (value !== null)
          minLength = minLength === null ? value : Math.max(minLength, value);
        break;
      case "max":
        if (value !== null)
          maxLength = maxLength === null ? value : Math.min(maxLength, value);
        break;
      case "length":
        if (value !== null) {
          minLength = value;
          maxLength = value;
        }
        break;
      case "regex": {
        const regex = check?.regex;
        if (regex instanceof RegExp)
          node.pattern = regex.source;
        break;
      }
      case "email":
        node.format = "email";
        break;
      case "url":
        node.format = "uri";
        break;
      case "uuid":
        node.format = "uuid";
        break;
      case "datetime":
        node.format = "date-time";
        break;
      case "date":
        node.format = "date";
        break;
      case "time":
        node.format = "time";
        break;
      case "ip":
        node.format = check?.version === "v4" ? "ipv4" : check?.version === "v6" ? "ipv6" : "ip";
        break;
      default:
        break;
    }
  }
  if (minLength !== null)
    node.minLength = minLength;
  if (maxLength !== null)
    node.maxLength = maxLength;
  return node;
}
function convertNumber(def) {
  const node = { type: "number" };
  const checks = Array.isArray(def.checks) ? def.checks : [];
  let minimum = null;
  let maximum = null;
  let exclusiveMinimum = null;
  let exclusiveMaximum = null;
  for (const check of checks) {
    const kind = typeof check?.kind === "string" ? check.kind : "";
    const value = typeof check?.value === "number" ? check.value : null;
    if (kind === "int") {
      node.type = "integer";
      continue;
    }
    if (value === null)
      continue;
    const inclusive = check?.inclusive !== false;
    if (kind === "min") {
      if (inclusive)
        minimum = minimum === null ? value : Math.max(minimum, value);
      else
        exclusiveMinimum = exclusiveMinimum === null ? value : Math.max(exclusiveMinimum, value);
    } else if (kind === "max") {
      if (inclusive)
        maximum = maximum === null ? value : Math.min(maximum, value);
      else
        exclusiveMaximum = exclusiveMaximum === null ? value : Math.min(exclusiveMaximum, value);
    } else if (kind === "multipleOf") {
      node.multipleOf = value;
    }
  }
  if (minimum !== null)
    node.minimum = minimum;
  if (maximum !== null)
    node.maximum = maximum;
  if (exclusiveMinimum !== null)
    node.exclusiveMinimum = exclusiveMinimum;
  if (exclusiveMaximum !== null)
    node.exclusiveMaximum = exclusiveMaximum;
  return node;
}
function convertObject(def, path22, depth, ctx) {
  const shape = readShape(def, path22, ctx);
  const properties = {};
  const required = [];
  for (const [key, child] of Object.entries(shape)) {
    const childPath = path22 === "$" ? key : `${path22}.${key}`;
    properties[key] = convertNode(child, childPath, depth + 1, ctx);
    if (isRequiredSchema(child))
      required.push(key);
  }
  const node = { type: "object", properties, additionalProperties: false };
  if (required.length > 0)
    node.required = required;
  return node;
}
function convertArray(def, path22, depth, ctx) {
  const itemSchema = isZodLike(def.type) ? def.type : null;
  const node = {
    type: "array",
    items: itemSchema ? convertNode(itemSchema, `${path22}[]`, depth + 1, ctx) : fallbackObject(ctx, `${path22}[]`, "ZodArray", '\u7F3A\u5C11\u5143\u7D20 schema\uFF0Citems \u964D\u7EA7\u4E3A {type:"object"}')
  };
  const exact = readLengthValue(def.exactLength);
  const min = readLengthValue(def.minLength);
  const max = readLengthValue(def.maxLength);
  if (exact !== null) {
    node.minItems = exact;
    node.maxItems = exact;
  } else {
    if (min !== null)
      node.minItems = min;
    if (max !== null)
      node.maxItems = max;
  }
  return node;
}
function convertUnion(def, path22, depth, ctx) {
  const options = Array.isArray(def.options) ? def.options.filter(isZodLike) : [];
  if (options.length === 0) {
    return fallbackObject(ctx, path22, "ZodUnion", 'union \u65E0\u53EF\u7528\u9009\u9879\uFF0C\u5DF2\u964D\u7EA7\u4E3A {type:"object"}');
  }
  return {
    anyOf: options.map((option, index) => convertNode(option, `${path22}|${index + 1}`, depth + 1, ctx))
  };
}
function convertRecord(def, path22, depth, ctx) {
  const valueSchema = isZodLike(def.valueType) ? def.valueType : null;
  return {
    type: "object",
    additionalProperties: valueSchema ? convertNode(valueSchema, `${path22}.*`, depth + 1, ctx) : true
  };
}
function convertLazy(schema, def, path22, depth, ctx) {
  if (ctx.lazyStack.has(schema)) {
    return fallbackObject(ctx, path22, "ZodLazy", '\u68C0\u6D4B\u5230\u9012\u5F52\u5F15\u7528\uFF0C\u5DF2\u622A\u65AD\u4E3A {type:"object"}');
  }
  let target = null;
  try {
    target = typeof def.getter === "function" ? def.getter() : null;
  } catch (err) {
    warn(ctx, path22, "ZodLazy", `getter() \u629B\u9519\uFF1A${err instanceof Error ? err.message : String(err)}`);
    return { type: "object" };
  }
  if (!isZodLike(target)) {
    return fallbackObject(ctx, path22, "ZodLazy", 'getter() \u672A\u8FD4\u56DE schema\uFF0C\u5DF2\u964D\u7EA7\u4E3A {type:"object"}');
  }
  ctx.lazyStack.add(schema);
  try {
    return convertNode(target, path22, depth + 1, ctx);
  } finally {
    ctx.lazyStack.delete(schema);
  }
}
function convertByType(schema, def, typeName, path22, depth, ctx) {
  switch (typeName) {
    case "ZodObject":
      return convertObject(def, path22, depth, ctx);
    case "ZodString":
      return convertString(def);
    case "ZodNumber":
      return convertNumber(def);
    case "ZodBoolean":
      return { type: "boolean" };
    case "ZodEnum": {
      const values = Array.isArray(def.values) ? def.values.filter((v) => typeof v === "string") : [];
      if (values.length === 0) {
        return fallbackObject(ctx, path22, "ZodEnum", 'enum \u503C\u4E3A\u7A7A\u6216\u975E\u5B57\u7B26\u4E32\uFF0C\u5DF2\u964D\u7EA7\u4E3A {type:"object"}');
      }
      return { type: "string", enum: [...values] };
    }
    case "ZodLiteral": {
      const value = def.value;
      const node = { enum: [value] };
      if (typeof value === "string")
        node.type = "string";
      else if (typeof value === "number")
        node.type = "number";
      else if (typeof value === "boolean")
        node.type = "boolean";
      else if (value === null)
        node.type = "null";
      else
        warn(ctx, path22, "ZodLiteral", "literal \u503C\u975E\u539F\u59CB\u7C7B\u578B\uFF0C\u4EC5\u8F93\u51FA enum");
      return node;
    }
    case "ZodArray":
      return convertArray(def, path22, depth, ctx);
    case "ZodOptional":
    case "ZodDefault": {
      const inner = isZodLike(def.innerType) ? def.innerType : null;
      return inner ? convertNode(inner, path22, depth + 1, ctx) : fallbackObject(ctx, path22, typeName, '\u7F3A\u5C11 innerType\uFF0C\u5DF2\u964D\u7EA7\u4E3A {type:"object"}');
    }
    case "ZodNullable": {
      const inner = isZodLike(def.innerType) ? def.innerType : null;
      if (!inner)
        return fallbackObject(ctx, path22, "ZodNullable", '\u7F3A\u5C11 innerType\uFF0C\u5DF2\u964D\u7EA7\u4E3A {type:"object"}');
      return { anyOf: [convertNode(inner, path22, depth + 1, ctx), { type: "null" }] };
    }
    case "ZodUnion":
      return convertUnion(def, path22, depth, ctx);
    case "ZodRecord":
      return convertRecord(def, path22, depth, ctx);
    case "ZodLazy":
      return convertLazy(schema, def, path22, depth, ctx);
    case "ZodEffects": {
      const inner = isZodLike(def.schema) ? def.schema : null;
      return inner ? convertNode(inner, path22, depth + 1, ctx) : fallbackObject(ctx, path22, "ZodEffects", '\u7F3A\u5C11 schema\uFF0C\u5DF2\u964D\u7EA7\u4E3A {type:"object"}');
    }
    default:
      return fallbackObject(ctx, path22, typeName, `\u4E0D\u652F\u6301\u7684 zod \u7C7B\u578B ${typeName}\uFF0C\u5DF2\u964D\u7EA7\u4E3A {type:"object"}`);
  }
}
function convertNode(schema, path22, depth, ctx) {
  if (depth > MAX_DEPTH) {
    return fallbackObject(ctx, path22, "depth", `\u5D4C\u5957\u8D85\u8FC7 ${MAX_DEPTH} \u5C42\uFF0C\u5DF2\u964D\u7EA7\u4E3A {type:"object"}`);
  }
  const def = readDef(schema);
  if (!def) {
    return fallbackObject(ctx, path22, "unknown", '\u4E0D\u662F\u53EF\u8BC6\u522B\u7684 zod schema\uFF08\u7F3A\u5C11 _def\uFF09\uFF0C\u5DF2\u964D\u7EA7\u4E3A {type:"object"}');
  }
  const typeName = typeof def.typeName === "string" ? def.typeName : "unknown";
  const node = convertByType(schema, def, typeName, path22, depth, ctx);
  if (typeof def.description === "string" && def.description.trim() && node.description === void 0) {
    node.description = def.description.trim();
  }
  return node;
}
function zodToJsonSchema(schema, options = {}) {
  const ctx = { warnings: [], lazyStack: /* @__PURE__ */ new Set() };
  const rootPath = options.rootPath ?? "$";
  const converted = convertNode(schema, rootPath, 0, ctx);
  if (converted.type !== "object") {
    warn(ctx, rootPath, "root", `\u6839 schema \u7C7B\u578B\u4E3A ${converted.type ?? "\u672A\u77E5"}\uFF0Cfunction.parameters \u8981\u6C42 object\uFF0C\u5DF2\u964D\u7EA7\u4E3A\u7A7A object`);
    return { schema: { type: "object", properties: {}, additionalProperties: false }, warnings: ctx.warnings };
  }
  const root = {
    type: "object",
    properties: converted.properties ?? {},
    ...converted.required && converted.required.length > 0 ? { required: converted.required } : {},
    additionalProperties: false
  };
  if (converted.description)
    root.description = converted.description;
  return { schema: root, warnings: ctx.warnings };
}

// packages/core/dist/tools/registry.js
var ToolRegistry = class {
  store = /* @__PURE__ */ new Map();
  /** 最近一次 toolSchemas() 的 schema 降级记录（诊断用；每次调用重置）。 */
  schemaWarnings = [];
  register(def, opts) {
    if (this.store.has(def.name) && !opts?.force) {
      throw new Error(`\u5DE5\u5177\u5DF2\u6CE8\u518C\uFF1A${def.name}`);
    }
    this.store.set(def.name, def);
  }
  get(name) {
    return this.store.get(name);
  }
  list() {
    return Array.from(this.store.values());
  }
  has(name) {
    return this.store.has(name);
  }
  /** 精确撤销单个工具（插件卸载 / 桥接 dispose 用）；返回是否真的删除了。 */
  unregister(name) {
    return this.store.delete(name);
  }
  clear() {
    this.store.clear();
  }
  /** 最近一次 toolSchemas() 中发生的 schema 降级（未知 zod 类型/畸形 schema）。 */
  getSchemaWarnings() {
    return this.schemaWarnings;
  }
  /**
   * 取工具参数的 JSON Schema：显式 `parameters`（扩展工具自带 JSON Schema）优先，
   * 否则由 zod schema 转换（见 tools/jsonSchema.ts）。
   * 转换异常一律 fail-closed 回退空 object——坏 schema 不能拖垮整轮对话。
   */
  parametersFor(def) {
    if (def.parameters !== void 0)
      return def.parameters;
    try {
      const { schema, warnings } = zodToJsonSchema(def.schema);
      for (const warning of warnings)
        this.schemaWarnings.push({ tool: def.name, warning });
      return schema;
    } catch (err) {
      this.schemaWarnings.push({
        tool: def.name,
        warning: {
          path: "$",
          typeName: "unknown",
          reason: `zod\u2192JSON Schema \u8F6C\u6362\u5F02\u5E38\uFF08\u5DF2\u56DE\u9000\u7A7A object\uFF09\uFF1A${err instanceof Error ? err.message : String(err)}`
        }
      });
      return { ...EMPTY_TOOL_PARAMETERS, properties: {} };
    }
  }
  /**
   * 输出 OpenAI function 数组格式。
   * parameters 优先用工具显式声明的 JSON Schema（扩展工具），否则由 zod schema 转换；
   * 内置工具的参数（类型/必填/枚举/边界）因此对模型可见（P2-1）。
   */
  toolSchemas(toolsOnly) {
    this.schemaWarnings = [];
    const defs = toolsOnly ? this.list().filter((d) => toolsOnly.includes(d.name)) : this.list();
    return defs.map((d) => ({
      type: "function",
      function: {
        name: d.name,
        description: d.description || "",
        parameters: this.parametersFor(d)
      }
    }));
  }
};

// node_modules/.pnpm/zod@3.23.0/node_modules/zod/lib/index.mjs
var util;
(function(util2) {
  util2.assertEqual = (val) => val;
  function assertIs(_arg) {
  }
  util2.assertIs = assertIs;
  function assertNever(_x) {
    throw new Error();
  }
  util2.assertNever = assertNever;
  util2.arrayToEnum = (items) => {
    const obj = {};
    for (const item of items) {
      obj[item] = item;
    }
    return obj;
  };
  util2.getValidEnumValues = (obj) => {
    const validKeys = util2.objectKeys(obj).filter((k) => typeof obj[obj[k]] !== "number");
    const filtered = {};
    for (const k of validKeys) {
      filtered[k] = obj[k];
    }
    return util2.objectValues(filtered);
  };
  util2.objectValues = (obj) => {
    return util2.objectKeys(obj).map(function(e) {
      return obj[e];
    });
  };
  util2.objectKeys = typeof Object.keys === "function" ? (obj) => Object.keys(obj) : (object) => {
    const keys = [];
    for (const key in object) {
      if (Object.prototype.hasOwnProperty.call(object, key)) {
        keys.push(key);
      }
    }
    return keys;
  };
  util2.find = (arr, checker) => {
    for (const item of arr) {
      if (checker(item))
        return item;
    }
    return void 0;
  };
  util2.isInteger = typeof Number.isInteger === "function" ? (val) => Number.isInteger(val) : (val) => typeof val === "number" && isFinite(val) && Math.floor(val) === val;
  function joinValues(array, separator = " | ") {
    return array.map((val) => typeof val === "string" ? `'${val}'` : val).join(separator);
  }
  util2.joinValues = joinValues;
  util2.jsonStringifyReplacer = (_, value) => {
    if (typeof value === "bigint") {
      return value.toString();
    }
    return value;
  };
})(util || (util = {}));
var objectUtil;
(function(objectUtil2) {
  objectUtil2.mergeShapes = (first, second) => {
    return {
      ...first,
      ...second
      // second overwrites first
    };
  };
})(objectUtil || (objectUtil = {}));
var ZodParsedType = util.arrayToEnum([
  "string",
  "nan",
  "number",
  "integer",
  "float",
  "boolean",
  "date",
  "bigint",
  "symbol",
  "function",
  "undefined",
  "null",
  "array",
  "object",
  "unknown",
  "promise",
  "void",
  "never",
  "map",
  "set"
]);
var getParsedType = (data) => {
  const t = typeof data;
  switch (t) {
    case "undefined":
      return ZodParsedType.undefined;
    case "string":
      return ZodParsedType.string;
    case "number":
      return isNaN(data) ? ZodParsedType.nan : ZodParsedType.number;
    case "boolean":
      return ZodParsedType.boolean;
    case "function":
      return ZodParsedType.function;
    case "bigint":
      return ZodParsedType.bigint;
    case "symbol":
      return ZodParsedType.symbol;
    case "object":
      if (Array.isArray(data)) {
        return ZodParsedType.array;
      }
      if (data === null) {
        return ZodParsedType.null;
      }
      if (data.then && typeof data.then === "function" && data.catch && typeof data.catch === "function") {
        return ZodParsedType.promise;
      }
      if (typeof Map !== "undefined" && data instanceof Map) {
        return ZodParsedType.map;
      }
      if (typeof Set !== "undefined" && data instanceof Set) {
        return ZodParsedType.set;
      }
      if (typeof Date !== "undefined" && data instanceof Date) {
        return ZodParsedType.date;
      }
      return ZodParsedType.object;
    default:
      return ZodParsedType.unknown;
  }
};
var ZodIssueCode = util.arrayToEnum([
  "invalid_type",
  "invalid_literal",
  "custom",
  "invalid_union",
  "invalid_union_discriminator",
  "invalid_enum_value",
  "unrecognized_keys",
  "invalid_arguments",
  "invalid_return_type",
  "invalid_date",
  "invalid_string",
  "too_small",
  "too_big",
  "invalid_intersection_types",
  "not_multiple_of",
  "not_finite"
]);
var quotelessJson = (obj) => {
  const json = JSON.stringify(obj, null, 2);
  return json.replace(/"([^"]+)":/g, "$1:");
};
var ZodError = class _ZodError extends Error {
  constructor(issues) {
    super();
    this.issues = [];
    this.addIssue = (sub) => {
      this.issues = [...this.issues, sub];
    };
    this.addIssues = (subs = []) => {
      this.issues = [...this.issues, ...subs];
    };
    const actualProto = new.target.prototype;
    if (Object.setPrototypeOf) {
      Object.setPrototypeOf(this, actualProto);
    } else {
      this.__proto__ = actualProto;
    }
    this.name = "ZodError";
    this.issues = issues;
  }
  get errors() {
    return this.issues;
  }
  format(_mapper) {
    const mapper = _mapper || function(issue) {
      return issue.message;
    };
    const fieldErrors = { _errors: [] };
    const processError = (error) => {
      for (const issue of error.issues) {
        if (issue.code === "invalid_union") {
          issue.unionErrors.map(processError);
        } else if (issue.code === "invalid_return_type") {
          processError(issue.returnTypeError);
        } else if (issue.code === "invalid_arguments") {
          processError(issue.argumentsError);
        } else if (issue.path.length === 0) {
          fieldErrors._errors.push(mapper(issue));
        } else {
          let curr = fieldErrors;
          let i = 0;
          while (i < issue.path.length) {
            const el = issue.path[i];
            const terminal = i === issue.path.length - 1;
            if (!terminal) {
              curr[el] = curr[el] || { _errors: [] };
            } else {
              curr[el] = curr[el] || { _errors: [] };
              curr[el]._errors.push(mapper(issue));
            }
            curr = curr[el];
            i++;
          }
        }
      }
    };
    processError(this);
    return fieldErrors;
  }
  static assert(value) {
    if (!(value instanceof _ZodError)) {
      throw new Error(`Not a ZodError: ${value}`);
    }
  }
  toString() {
    return this.message;
  }
  get message() {
    return JSON.stringify(this.issues, util.jsonStringifyReplacer, 2);
  }
  get isEmpty() {
    return this.issues.length === 0;
  }
  flatten(mapper = (issue) => issue.message) {
    const fieldErrors = {};
    const formErrors = [];
    for (const sub of this.issues) {
      if (sub.path.length > 0) {
        fieldErrors[sub.path[0]] = fieldErrors[sub.path[0]] || [];
        fieldErrors[sub.path[0]].push(mapper(sub));
      } else {
        formErrors.push(mapper(sub));
      }
    }
    return { formErrors, fieldErrors };
  }
  get formErrors() {
    return this.flatten();
  }
};
ZodError.create = (issues) => {
  const error = new ZodError(issues);
  return error;
};
var errorMap = (issue, _ctx) => {
  let message;
  switch (issue.code) {
    case ZodIssueCode.invalid_type:
      if (issue.received === ZodParsedType.undefined) {
        message = "Required";
      } else {
        message = `Expected ${issue.expected}, received ${issue.received}`;
      }
      break;
    case ZodIssueCode.invalid_literal:
      message = `Invalid literal value, expected ${JSON.stringify(issue.expected, util.jsonStringifyReplacer)}`;
      break;
    case ZodIssueCode.unrecognized_keys:
      message = `Unrecognized key(s) in object: ${util.joinValues(issue.keys, ", ")}`;
      break;
    case ZodIssueCode.invalid_union:
      message = `Invalid input`;
      break;
    case ZodIssueCode.invalid_union_discriminator:
      message = `Invalid discriminator value. Expected ${util.joinValues(issue.options)}`;
      break;
    case ZodIssueCode.invalid_enum_value:
      message = `Invalid enum value. Expected ${util.joinValues(issue.options)}, received '${issue.received}'`;
      break;
    case ZodIssueCode.invalid_arguments:
      message = `Invalid function arguments`;
      break;
    case ZodIssueCode.invalid_return_type:
      message = `Invalid function return type`;
      break;
    case ZodIssueCode.invalid_date:
      message = `Invalid date`;
      break;
    case ZodIssueCode.invalid_string:
      if (typeof issue.validation === "object") {
        if ("includes" in issue.validation) {
          message = `Invalid input: must include "${issue.validation.includes}"`;
          if (typeof issue.validation.position === "number") {
            message = `${message} at one or more positions greater than or equal to ${issue.validation.position}`;
          }
        } else if ("startsWith" in issue.validation) {
          message = `Invalid input: must start with "${issue.validation.startsWith}"`;
        } else if ("endsWith" in issue.validation) {
          message = `Invalid input: must end with "${issue.validation.endsWith}"`;
        } else {
          util.assertNever(issue.validation);
        }
      } else if (issue.validation !== "regex") {
        message = `Invalid ${issue.validation}`;
      } else {
        message = "Invalid";
      }
      break;
    case ZodIssueCode.too_small:
      if (issue.type === "array")
        message = `Array must contain ${issue.exact ? "exactly" : issue.inclusive ? `at least` : `more than`} ${issue.minimum} element(s)`;
      else if (issue.type === "string")
        message = `String must contain ${issue.exact ? "exactly" : issue.inclusive ? `at least` : `over`} ${issue.minimum} character(s)`;
      else if (issue.type === "number")
        message = `Number must be ${issue.exact ? `exactly equal to ` : issue.inclusive ? `greater than or equal to ` : `greater than `}${issue.minimum}`;
      else if (issue.type === "date")
        message = `Date must be ${issue.exact ? `exactly equal to ` : issue.inclusive ? `greater than or equal to ` : `greater than `}${new Date(Number(issue.minimum))}`;
      else
        message = "Invalid input";
      break;
    case ZodIssueCode.too_big:
      if (issue.type === "array")
        message = `Array must contain ${issue.exact ? `exactly` : issue.inclusive ? `at most` : `less than`} ${issue.maximum} element(s)`;
      else if (issue.type === "string")
        message = `String must contain ${issue.exact ? `exactly` : issue.inclusive ? `at most` : `under`} ${issue.maximum} character(s)`;
      else if (issue.type === "number")
        message = `Number must be ${issue.exact ? `exactly` : issue.inclusive ? `less than or equal to` : `less than`} ${issue.maximum}`;
      else if (issue.type === "bigint")
        message = `BigInt must be ${issue.exact ? `exactly` : issue.inclusive ? `less than or equal to` : `less than`} ${issue.maximum}`;
      else if (issue.type === "date")
        message = `Date must be ${issue.exact ? `exactly` : issue.inclusive ? `smaller than or equal to` : `smaller than`} ${new Date(Number(issue.maximum))}`;
      else
        message = "Invalid input";
      break;
    case ZodIssueCode.custom:
      message = `Invalid input`;
      break;
    case ZodIssueCode.invalid_intersection_types:
      message = `Intersection results could not be merged`;
      break;
    case ZodIssueCode.not_multiple_of:
      message = `Number must be a multiple of ${issue.multipleOf}`;
      break;
    case ZodIssueCode.not_finite:
      message = "Number must be finite";
      break;
    default:
      message = _ctx.defaultError;
      util.assertNever(issue);
  }
  return { message };
};
var overrideErrorMap = errorMap;
function setErrorMap(map) {
  overrideErrorMap = map;
}
function getErrorMap() {
  return overrideErrorMap;
}
var makeIssue = (params) => {
  const { data, path: path22, errorMaps, issueData } = params;
  const fullPath = [...path22, ...issueData.path || []];
  const fullIssue = {
    ...issueData,
    path: fullPath
  };
  if (issueData.message !== void 0) {
    return {
      ...issueData,
      path: fullPath,
      message: issueData.message
    };
  }
  let errorMessage = "";
  const maps = errorMaps.filter((m) => !!m).slice().reverse();
  for (const map of maps) {
    errorMessage = map(fullIssue, { data, defaultError: errorMessage }).message;
  }
  return {
    ...issueData,
    path: fullPath,
    message: errorMessage
  };
};
var EMPTY_PATH = [];
function addIssueToContext(ctx, issueData) {
  const overrideMap = getErrorMap();
  const issue = makeIssue({
    issueData,
    data: ctx.data,
    path: ctx.path,
    errorMaps: [
      ctx.common.contextualErrorMap,
      ctx.schemaErrorMap,
      overrideMap,
      overrideMap === errorMap ? void 0 : errorMap
      // then global default map
    ].filter((x) => !!x)
  });
  ctx.common.issues.push(issue);
}
var ParseStatus = class _ParseStatus {
  constructor() {
    this.value = "valid";
  }
  dirty() {
    if (this.value === "valid")
      this.value = "dirty";
  }
  abort() {
    if (this.value !== "aborted")
      this.value = "aborted";
  }
  static mergeArray(status, results) {
    const arrayValue = [];
    for (const s of results) {
      if (s.status === "aborted")
        return INVALID;
      if (s.status === "dirty")
        status.dirty();
      arrayValue.push(s.value);
    }
    return { status: status.value, value: arrayValue };
  }
  static async mergeObjectAsync(status, pairs) {
    const syncPairs = [];
    for (const pair of pairs) {
      const key = await pair.key;
      const value = await pair.value;
      syncPairs.push({
        key,
        value
      });
    }
    return _ParseStatus.mergeObjectSync(status, syncPairs);
  }
  static mergeObjectSync(status, pairs) {
    const finalObject = {};
    for (const pair of pairs) {
      const { key, value } = pair;
      if (key.status === "aborted")
        return INVALID;
      if (value.status === "aborted")
        return INVALID;
      if (key.status === "dirty")
        status.dirty();
      if (value.status === "dirty")
        status.dirty();
      if (key.value !== "__proto__" && (typeof value.value !== "undefined" || pair.alwaysSet)) {
        finalObject[key.value] = value.value;
      }
    }
    return { status: status.value, value: finalObject };
  }
};
var INVALID = Object.freeze({
  status: "aborted"
});
var DIRTY = (value) => ({ status: "dirty", value });
var OK = (value) => ({ status: "valid", value });
var isAborted2 = (x) => x.status === "aborted";
var isDirty = (x) => x.status === "dirty";
var isValid = (x) => x.status === "valid";
var isAsync = (x) => typeof Promise !== "undefined" && x instanceof Promise;
function __classPrivateFieldGet(receiver, state, kind, f) {
  if (kind === "a" && !f) throw new TypeError("Private accessor was defined without a getter");
  if (typeof state === "function" ? receiver !== state || !f : !state.has(receiver)) throw new TypeError("Cannot read private member from an object whose class did not declare it");
  return kind === "m" ? f : kind === "a" ? f.call(receiver) : f ? f.value : state.get(receiver);
}
function __classPrivateFieldSet(receiver, state, value, kind, f) {
  if (kind === "m") throw new TypeError("Private method is not writable");
  if (kind === "a" && !f) throw new TypeError("Private accessor was defined without a setter");
  if (typeof state === "function" ? receiver !== state || !f : !state.has(receiver)) throw new TypeError("Cannot write private member to an object whose class did not declare it");
  return kind === "a" ? f.call(receiver, value) : f ? f.value = value : state.set(receiver, value), value;
}
var errorUtil;
(function(errorUtil2) {
  errorUtil2.errToObj = (message) => typeof message === "string" ? { message } : message || {};
  errorUtil2.toString = (message) => typeof message === "string" ? message : message === null || message === void 0 ? void 0 : message.message;
})(errorUtil || (errorUtil = {}));
var _ZodEnum_cache;
var _ZodNativeEnum_cache;
var ParseInputLazyPath = class {
  constructor(parent, value, path22, key) {
    this._cachedPath = [];
    this.parent = parent;
    this.data = value;
    this._path = path22;
    this._key = key;
  }
  get path() {
    if (!this._cachedPath.length) {
      if (this._key instanceof Array) {
        this._cachedPath.push(...this._path, ...this._key);
      } else {
        this._cachedPath.push(...this._path, this._key);
      }
    }
    return this._cachedPath;
  }
};
var handleResult = (ctx, result) => {
  if (isValid(result)) {
    return { success: true, data: result.value };
  } else {
    if (!ctx.common.issues.length) {
      throw new Error("Validation failed but no issues detected.");
    }
    return {
      success: false,
      get error() {
        if (this._error)
          return this._error;
        const error = new ZodError(ctx.common.issues);
        this._error = error;
        return this._error;
      }
    };
  }
};
function processCreateParams(params) {
  if (!params)
    return {};
  const { errorMap: errorMap2, invalid_type_error, required_error, description } = params;
  if (errorMap2 && (invalid_type_error || required_error)) {
    throw new Error(`Can't use "invalid_type_error" or "required_error" in conjunction with custom error map.`);
  }
  if (errorMap2)
    return { errorMap: errorMap2, description };
  const customMap = (iss, ctx) => {
    var _a, _b;
    const { message } = params;
    if (iss.code === "invalid_enum_value") {
      return { message: message !== null && message !== void 0 ? message : ctx.defaultError };
    }
    if (typeof ctx.data === "undefined") {
      return { message: (_a = message !== null && message !== void 0 ? message : required_error) !== null && _a !== void 0 ? _a : ctx.defaultError };
    }
    if (iss.code !== "invalid_type")
      return { message: ctx.defaultError };
    return { message: (_b = message !== null && message !== void 0 ? message : invalid_type_error) !== null && _b !== void 0 ? _b : ctx.defaultError };
  };
  return { errorMap: customMap, description };
}
var ZodType = class {
  constructor(def) {
    this.spa = this.safeParseAsync;
    this._def = def;
    this.parse = this.parse.bind(this);
    this.safeParse = this.safeParse.bind(this);
    this.parseAsync = this.parseAsync.bind(this);
    this.safeParseAsync = this.safeParseAsync.bind(this);
    this.spa = this.spa.bind(this);
    this.refine = this.refine.bind(this);
    this.refinement = this.refinement.bind(this);
    this.superRefine = this.superRefine.bind(this);
    this.optional = this.optional.bind(this);
    this.nullable = this.nullable.bind(this);
    this.nullish = this.nullish.bind(this);
    this.array = this.array.bind(this);
    this.promise = this.promise.bind(this);
    this.or = this.or.bind(this);
    this.and = this.and.bind(this);
    this.transform = this.transform.bind(this);
    this.brand = this.brand.bind(this);
    this.default = this.default.bind(this);
    this.catch = this.catch.bind(this);
    this.describe = this.describe.bind(this);
    this.pipe = this.pipe.bind(this);
    this.readonly = this.readonly.bind(this);
    this.isNullable = this.isNullable.bind(this);
    this.isOptional = this.isOptional.bind(this);
  }
  get description() {
    return this._def.description;
  }
  _getType(input) {
    return getParsedType(input.data);
  }
  _getOrReturnCtx(input, ctx) {
    return ctx || {
      common: input.parent.common,
      data: input.data,
      parsedType: getParsedType(input.data),
      schemaErrorMap: this._def.errorMap,
      path: input.path,
      parent: input.parent
    };
  }
  _processInputParams(input) {
    return {
      status: new ParseStatus(),
      ctx: {
        common: input.parent.common,
        data: input.data,
        parsedType: getParsedType(input.data),
        schemaErrorMap: this._def.errorMap,
        path: input.path,
        parent: input.parent
      }
    };
  }
  _parseSync(input) {
    const result = this._parse(input);
    if (isAsync(result)) {
      throw new Error("Synchronous parse encountered promise.");
    }
    return result;
  }
  _parseAsync(input) {
    const result = this._parse(input);
    return Promise.resolve(result);
  }
  parse(data, params) {
    const result = this.safeParse(data, params);
    if (result.success)
      return result.data;
    throw result.error;
  }
  safeParse(data, params) {
    var _a;
    const ctx = {
      common: {
        issues: [],
        async: (_a = params === null || params === void 0 ? void 0 : params.async) !== null && _a !== void 0 ? _a : false,
        contextualErrorMap: params === null || params === void 0 ? void 0 : params.errorMap
      },
      path: (params === null || params === void 0 ? void 0 : params.path) || [],
      schemaErrorMap: this._def.errorMap,
      parent: null,
      data,
      parsedType: getParsedType(data)
    };
    const result = this._parseSync({ data, path: ctx.path, parent: ctx });
    return handleResult(ctx, result);
  }
  async parseAsync(data, params) {
    const result = await this.safeParseAsync(data, params);
    if (result.success)
      return result.data;
    throw result.error;
  }
  async safeParseAsync(data, params) {
    const ctx = {
      common: {
        issues: [],
        contextualErrorMap: params === null || params === void 0 ? void 0 : params.errorMap,
        async: true
      },
      path: (params === null || params === void 0 ? void 0 : params.path) || [],
      schemaErrorMap: this._def.errorMap,
      parent: null,
      data,
      parsedType: getParsedType(data)
    };
    const maybeAsyncResult = this._parse({ data, path: ctx.path, parent: ctx });
    const result = await (isAsync(maybeAsyncResult) ? maybeAsyncResult : Promise.resolve(maybeAsyncResult));
    return handleResult(ctx, result);
  }
  refine(check, message) {
    const getIssueProperties = (val) => {
      if (typeof message === "string" || typeof message === "undefined") {
        return { message };
      } else if (typeof message === "function") {
        return message(val);
      } else {
        return message;
      }
    };
    return this._refinement((val, ctx) => {
      const result = check(val);
      const setError = () => ctx.addIssue({
        code: ZodIssueCode.custom,
        ...getIssueProperties(val)
      });
      if (typeof Promise !== "undefined" && result instanceof Promise) {
        return result.then((data) => {
          if (!data) {
            setError();
            return false;
          } else {
            return true;
          }
        });
      }
      if (!result) {
        setError();
        return false;
      } else {
        return true;
      }
    });
  }
  refinement(check, refinementData) {
    return this._refinement((val, ctx) => {
      if (!check(val)) {
        ctx.addIssue(typeof refinementData === "function" ? refinementData(val, ctx) : refinementData);
        return false;
      } else {
        return true;
      }
    });
  }
  _refinement(refinement) {
    return new ZodEffects({
      schema: this,
      typeName: ZodFirstPartyTypeKind.ZodEffects,
      effect: { type: "refinement", refinement }
    });
  }
  superRefine(refinement) {
    return this._refinement(refinement);
  }
  optional() {
    return ZodOptional.create(this, this._def);
  }
  nullable() {
    return ZodNullable.create(this, this._def);
  }
  nullish() {
    return this.nullable().optional();
  }
  array() {
    return ZodArray.create(this, this._def);
  }
  promise() {
    return ZodPromise.create(this, this._def);
  }
  or(option) {
    return ZodUnion.create([this, option], this._def);
  }
  and(incoming) {
    return ZodIntersection.create(this, incoming, this._def);
  }
  transform(transform) {
    return new ZodEffects({
      ...processCreateParams(this._def),
      schema: this,
      typeName: ZodFirstPartyTypeKind.ZodEffects,
      effect: { type: "transform", transform }
    });
  }
  default(def) {
    const defaultValueFunc = typeof def === "function" ? def : () => def;
    return new ZodDefault({
      ...processCreateParams(this._def),
      innerType: this,
      defaultValue: defaultValueFunc,
      typeName: ZodFirstPartyTypeKind.ZodDefault
    });
  }
  brand() {
    return new ZodBranded({
      typeName: ZodFirstPartyTypeKind.ZodBranded,
      type: this,
      ...processCreateParams(this._def)
    });
  }
  catch(def) {
    const catchValueFunc = typeof def === "function" ? def : () => def;
    return new ZodCatch({
      ...processCreateParams(this._def),
      innerType: this,
      catchValue: catchValueFunc,
      typeName: ZodFirstPartyTypeKind.ZodCatch
    });
  }
  describe(description) {
    const This = this.constructor;
    return new This({
      ...this._def,
      description
    });
  }
  pipe(target) {
    return ZodPipeline.create(this, target);
  }
  readonly() {
    return ZodReadonly.create(this);
  }
  isOptional() {
    return this.safeParse(void 0).success;
  }
  isNullable() {
    return this.safeParse(null).success;
  }
};
var cuidRegex = /^c[^\s-]{8,}$/i;
var cuid2Regex = /^[0-9a-z]+$/;
var ulidRegex = /^[0-9A-HJKMNP-TV-Z]{26}$/;
var uuidRegex = /^[0-9a-fA-F]{8}\b-[0-9a-fA-F]{4}\b-[0-9a-fA-F]{4}\b-[0-9a-fA-F]{4}\b-[0-9a-fA-F]{12}$/i;
var nanoidRegex = /^[a-z0-9_-]{21}$/i;
var durationRegex = /^[-+]?P(?!$)(?:(?:[-+]?\d+Y)|(?:[-+]?\d+[.,]\d+Y$))?(?:(?:[-+]?\d+M)|(?:[-+]?\d+[.,]\d+M$))?(?:(?:[-+]?\d+W)|(?:[-+]?\d+[.,]\d+W$))?(?:(?:[-+]?\d+D)|(?:[-+]?\d+[.,]\d+D$))?(?:T(?=[\d+-])(?:(?:[-+]?\d+H)|(?:[-+]?\d+[.,]\d+H$))?(?:(?:[-+]?\d+M)|(?:[-+]?\d+[.,]\d+M$))?(?:[-+]?\d+(?:[.,]\d+)?S)?)??$/;
var emailRegex = /^(?!\.)(?!.*\.\.)([A-Z0-9_'+\-\.]*)[A-Z0-9_+-]@([A-Z0-9][A-Z0-9\-]*\.)+[A-Z]{2,}$/i;
var _emojiRegex = `^(\\p{Extended_Pictographic}|\\p{Emoji_Component})+$`;
var emojiRegex;
var ipv4Regex = /^(?:(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])$/;
var ipv6Regex = /^(([a-f0-9]{1,4}:){7}|::([a-f0-9]{1,4}:){0,6}|([a-f0-9]{1,4}:){1}:([a-f0-9]{1,4}:){0,5}|([a-f0-9]{1,4}:){2}:([a-f0-9]{1,4}:){0,4}|([a-f0-9]{1,4}:){3}:([a-f0-9]{1,4}:){0,3}|([a-f0-9]{1,4}:){4}:([a-f0-9]{1,4}:){0,2}|([a-f0-9]{1,4}:){5}:([a-f0-9]{1,4}:){0,1})([a-f0-9]{1,4}|(((25[0-5])|(2[0-4][0-9])|(1[0-9]{2})|([0-9]{1,2}))\.){3}((25[0-5])|(2[0-4][0-9])|(1[0-9]{2})|([0-9]{1,2})))$/;
var base64Regex = /^([0-9a-zA-Z+/]{4})*(([0-9a-zA-Z+/]{2}==)|([0-9a-zA-Z+/]{3}=))?$/;
var dateRegexSource = `((\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-((0[13578]|1[02])-(0[1-9]|[12]\\d|3[01])|(0[469]|11)-(0[1-9]|[12]\\d|30)|(02)-(0[1-9]|1\\d|2[0-8])))`;
var dateRegex = new RegExp(`^${dateRegexSource}$`);
function timeRegexSource(args) {
  let regex = `([01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d`;
  if (args.precision) {
    regex = `${regex}\\.\\d{${args.precision}}`;
  } else if (args.precision == null) {
    regex = `${regex}(\\.\\d+)?`;
  }
  return regex;
}
function timeRegex(args) {
  return new RegExp(`^${timeRegexSource(args)}$`);
}
function datetimeRegex(args) {
  let regex = `${dateRegexSource}T${timeRegexSource(args)}`;
  const opts = [];
  opts.push(args.local ? `Z?` : `Z`);
  if (args.offset)
    opts.push(`([+-]\\d{2}:?\\d{2})`);
  regex = `${regex}(${opts.join("|")})`;
  return new RegExp(`^${regex}$`);
}
function isValidIP(ip, version) {
  if ((version === "v4" || !version) && ipv4Regex.test(ip)) {
    return true;
  }
  if ((version === "v6" || !version) && ipv6Regex.test(ip)) {
    return true;
  }
  return false;
}
var ZodString = class _ZodString extends ZodType {
  _parse(input) {
    if (this._def.coerce) {
      input.data = String(input.data);
    }
    const parsedType = this._getType(input);
    if (parsedType !== ZodParsedType.string) {
      const ctx2 = this._getOrReturnCtx(input);
      addIssueToContext(ctx2, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.string,
        received: ctx2.parsedType
      });
      return INVALID;
    }
    const status = new ParseStatus();
    let ctx = void 0;
    for (const check of this._def.checks) {
      if (check.kind === "min") {
        if (input.data.length < check.value) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.too_small,
            minimum: check.value,
            type: "string",
            inclusive: true,
            exact: false,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "max") {
        if (input.data.length > check.value) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.too_big,
            maximum: check.value,
            type: "string",
            inclusive: true,
            exact: false,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "length") {
        const tooBig = input.data.length > check.value;
        const tooSmall = input.data.length < check.value;
        if (tooBig || tooSmall) {
          ctx = this._getOrReturnCtx(input, ctx);
          if (tooBig) {
            addIssueToContext(ctx, {
              code: ZodIssueCode.too_big,
              maximum: check.value,
              type: "string",
              inclusive: true,
              exact: true,
              message: check.message
            });
          } else if (tooSmall) {
            addIssueToContext(ctx, {
              code: ZodIssueCode.too_small,
              minimum: check.value,
              type: "string",
              inclusive: true,
              exact: true,
              message: check.message
            });
          }
          status.dirty();
        }
      } else if (check.kind === "email") {
        if (!emailRegex.test(input.data)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            validation: "email",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "emoji") {
        if (!emojiRegex) {
          emojiRegex = new RegExp(_emojiRegex, "u");
        }
        if (!emojiRegex.test(input.data)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            validation: "emoji",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "uuid") {
        if (!uuidRegex.test(input.data)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            validation: "uuid",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "nanoid") {
        if (!nanoidRegex.test(input.data)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            validation: "nanoid",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "cuid") {
        if (!cuidRegex.test(input.data)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            validation: "cuid",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "cuid2") {
        if (!cuid2Regex.test(input.data)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            validation: "cuid2",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "ulid") {
        if (!ulidRegex.test(input.data)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            validation: "ulid",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "url") {
        try {
          new URL(input.data);
        } catch (_a) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            validation: "url",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "regex") {
        check.regex.lastIndex = 0;
        const testResult = check.regex.test(input.data);
        if (!testResult) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            validation: "regex",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "trim") {
        input.data = input.data.trim();
      } else if (check.kind === "includes") {
        if (!input.data.includes(check.value, check.position)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_string,
            validation: { includes: check.value, position: check.position },
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "toLowerCase") {
        input.data = input.data.toLowerCase();
      } else if (check.kind === "toUpperCase") {
        input.data = input.data.toUpperCase();
      } else if (check.kind === "startsWith") {
        if (!input.data.startsWith(check.value)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_string,
            validation: { startsWith: check.value },
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "endsWith") {
        if (!input.data.endsWith(check.value)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_string,
            validation: { endsWith: check.value },
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "datetime") {
        const regex = datetimeRegex(check);
        if (!regex.test(input.data)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_string,
            validation: "datetime",
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "date") {
        const regex = dateRegex;
        if (!regex.test(input.data)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_string,
            validation: "date",
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "time") {
        const regex = timeRegex(check);
        if (!regex.test(input.data)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_string,
            validation: "time",
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "duration") {
        if (!durationRegex.test(input.data)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            validation: "duration",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "ip") {
        if (!isValidIP(input.data, check.version)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            validation: "ip",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "base64") {
        if (!base64Regex.test(input.data)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            validation: "base64",
            code: ZodIssueCode.invalid_string,
            message: check.message
          });
          status.dirty();
        }
      } else {
        util.assertNever(check);
      }
    }
    return { status: status.value, value: input.data };
  }
  _regex(regex, validation, message) {
    return this.refinement((data) => regex.test(data), {
      validation,
      code: ZodIssueCode.invalid_string,
      ...errorUtil.errToObj(message)
    });
  }
  _addCheck(check) {
    return new _ZodString({
      ...this._def,
      checks: [...this._def.checks, check]
    });
  }
  email(message) {
    return this._addCheck({ kind: "email", ...errorUtil.errToObj(message) });
  }
  url(message) {
    return this._addCheck({ kind: "url", ...errorUtil.errToObj(message) });
  }
  emoji(message) {
    return this._addCheck({ kind: "emoji", ...errorUtil.errToObj(message) });
  }
  uuid(message) {
    return this._addCheck({ kind: "uuid", ...errorUtil.errToObj(message) });
  }
  nanoid(message) {
    return this._addCheck({ kind: "nanoid", ...errorUtil.errToObj(message) });
  }
  cuid(message) {
    return this._addCheck({ kind: "cuid", ...errorUtil.errToObj(message) });
  }
  cuid2(message) {
    return this._addCheck({ kind: "cuid2", ...errorUtil.errToObj(message) });
  }
  ulid(message) {
    return this._addCheck({ kind: "ulid", ...errorUtil.errToObj(message) });
  }
  base64(message) {
    return this._addCheck({ kind: "base64", ...errorUtil.errToObj(message) });
  }
  ip(options) {
    return this._addCheck({ kind: "ip", ...errorUtil.errToObj(options) });
  }
  datetime(options) {
    var _a, _b;
    if (typeof options === "string") {
      return this._addCheck({
        kind: "datetime",
        precision: null,
        offset: false,
        local: false,
        message: options
      });
    }
    return this._addCheck({
      kind: "datetime",
      precision: typeof (options === null || options === void 0 ? void 0 : options.precision) === "undefined" ? null : options === null || options === void 0 ? void 0 : options.precision,
      offset: (_a = options === null || options === void 0 ? void 0 : options.offset) !== null && _a !== void 0 ? _a : false,
      local: (_b = options === null || options === void 0 ? void 0 : options.local) !== null && _b !== void 0 ? _b : false,
      ...errorUtil.errToObj(options === null || options === void 0 ? void 0 : options.message)
    });
  }
  date(message) {
    return this._addCheck({ kind: "date", message });
  }
  time(options) {
    if (typeof options === "string") {
      return this._addCheck({
        kind: "time",
        precision: null,
        message: options
      });
    }
    return this._addCheck({
      kind: "time",
      precision: typeof (options === null || options === void 0 ? void 0 : options.precision) === "undefined" ? null : options === null || options === void 0 ? void 0 : options.precision,
      ...errorUtil.errToObj(options === null || options === void 0 ? void 0 : options.message)
    });
  }
  duration(message) {
    return this._addCheck({ kind: "duration", ...errorUtil.errToObj(message) });
  }
  regex(regex, message) {
    return this._addCheck({
      kind: "regex",
      regex,
      ...errorUtil.errToObj(message)
    });
  }
  includes(value, options) {
    return this._addCheck({
      kind: "includes",
      value,
      position: options === null || options === void 0 ? void 0 : options.position,
      ...errorUtil.errToObj(options === null || options === void 0 ? void 0 : options.message)
    });
  }
  startsWith(value, message) {
    return this._addCheck({
      kind: "startsWith",
      value,
      ...errorUtil.errToObj(message)
    });
  }
  endsWith(value, message) {
    return this._addCheck({
      kind: "endsWith",
      value,
      ...errorUtil.errToObj(message)
    });
  }
  min(minLength, message) {
    return this._addCheck({
      kind: "min",
      value: minLength,
      ...errorUtil.errToObj(message)
    });
  }
  max(maxLength, message) {
    return this._addCheck({
      kind: "max",
      value: maxLength,
      ...errorUtil.errToObj(message)
    });
  }
  length(len, message) {
    return this._addCheck({
      kind: "length",
      value: len,
      ...errorUtil.errToObj(message)
    });
  }
  /**
   * @deprecated Use z.string().min(1) instead.
   * @see {@link ZodString.min}
   */
  nonempty(message) {
    return this.min(1, errorUtil.errToObj(message));
  }
  trim() {
    return new _ZodString({
      ...this._def,
      checks: [...this._def.checks, { kind: "trim" }]
    });
  }
  toLowerCase() {
    return new _ZodString({
      ...this._def,
      checks: [...this._def.checks, { kind: "toLowerCase" }]
    });
  }
  toUpperCase() {
    return new _ZodString({
      ...this._def,
      checks: [...this._def.checks, { kind: "toUpperCase" }]
    });
  }
  get isDatetime() {
    return !!this._def.checks.find((ch) => ch.kind === "datetime");
  }
  get isDate() {
    return !!this._def.checks.find((ch) => ch.kind === "date");
  }
  get isTime() {
    return !!this._def.checks.find((ch) => ch.kind === "time");
  }
  get isDuration() {
    return !!this._def.checks.find((ch) => ch.kind === "duration");
  }
  get isEmail() {
    return !!this._def.checks.find((ch) => ch.kind === "email");
  }
  get isURL() {
    return !!this._def.checks.find((ch) => ch.kind === "url");
  }
  get isEmoji() {
    return !!this._def.checks.find((ch) => ch.kind === "emoji");
  }
  get isUUID() {
    return !!this._def.checks.find((ch) => ch.kind === "uuid");
  }
  get isNANOID() {
    return !!this._def.checks.find((ch) => ch.kind === "nanoid");
  }
  get isCUID() {
    return !!this._def.checks.find((ch) => ch.kind === "cuid");
  }
  get isCUID2() {
    return !!this._def.checks.find((ch) => ch.kind === "cuid2");
  }
  get isULID() {
    return !!this._def.checks.find((ch) => ch.kind === "ulid");
  }
  get isIP() {
    return !!this._def.checks.find((ch) => ch.kind === "ip");
  }
  get isBase64() {
    return !!this._def.checks.find((ch) => ch.kind === "base64");
  }
  get minLength() {
    let min = null;
    for (const ch of this._def.checks) {
      if (ch.kind === "min") {
        if (min === null || ch.value > min)
          min = ch.value;
      }
    }
    return min;
  }
  get maxLength() {
    let max = null;
    for (const ch of this._def.checks) {
      if (ch.kind === "max") {
        if (max === null || ch.value < max)
          max = ch.value;
      }
    }
    return max;
  }
};
ZodString.create = (params) => {
  var _a;
  return new ZodString({
    checks: [],
    typeName: ZodFirstPartyTypeKind.ZodString,
    coerce: (_a = params === null || params === void 0 ? void 0 : params.coerce) !== null && _a !== void 0 ? _a : false,
    ...processCreateParams(params)
  });
};
function floatSafeRemainder(val, step) {
  const valDecCount = (val.toString().split(".")[1] || "").length;
  const stepDecCount = (step.toString().split(".")[1] || "").length;
  const decCount = valDecCount > stepDecCount ? valDecCount : stepDecCount;
  const valInt = parseInt(val.toFixed(decCount).replace(".", ""));
  const stepInt = parseInt(step.toFixed(decCount).replace(".", ""));
  return valInt % stepInt / Math.pow(10, decCount);
}
var ZodNumber = class _ZodNumber extends ZodType {
  constructor() {
    super(...arguments);
    this.min = this.gte;
    this.max = this.lte;
    this.step = this.multipleOf;
  }
  _parse(input) {
    if (this._def.coerce) {
      input.data = Number(input.data);
    }
    const parsedType = this._getType(input);
    if (parsedType !== ZodParsedType.number) {
      const ctx2 = this._getOrReturnCtx(input);
      addIssueToContext(ctx2, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.number,
        received: ctx2.parsedType
      });
      return INVALID;
    }
    let ctx = void 0;
    const status = new ParseStatus();
    for (const check of this._def.checks) {
      if (check.kind === "int") {
        if (!util.isInteger(input.data)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_type,
            expected: "integer",
            received: "float",
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "min") {
        const tooSmall = check.inclusive ? input.data < check.value : input.data <= check.value;
        if (tooSmall) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.too_small,
            minimum: check.value,
            type: "number",
            inclusive: check.inclusive,
            exact: false,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "max") {
        const tooBig = check.inclusive ? input.data > check.value : input.data >= check.value;
        if (tooBig) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.too_big,
            maximum: check.value,
            type: "number",
            inclusive: check.inclusive,
            exact: false,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "multipleOf") {
        if (floatSafeRemainder(input.data, check.value) !== 0) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.not_multiple_of,
            multipleOf: check.value,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "finite") {
        if (!Number.isFinite(input.data)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.not_finite,
            message: check.message
          });
          status.dirty();
        }
      } else {
        util.assertNever(check);
      }
    }
    return { status: status.value, value: input.data };
  }
  gte(value, message) {
    return this.setLimit("min", value, true, errorUtil.toString(message));
  }
  gt(value, message) {
    return this.setLimit("min", value, false, errorUtil.toString(message));
  }
  lte(value, message) {
    return this.setLimit("max", value, true, errorUtil.toString(message));
  }
  lt(value, message) {
    return this.setLimit("max", value, false, errorUtil.toString(message));
  }
  setLimit(kind, value, inclusive, message) {
    return new _ZodNumber({
      ...this._def,
      checks: [
        ...this._def.checks,
        {
          kind,
          value,
          inclusive,
          message: errorUtil.toString(message)
        }
      ]
    });
  }
  _addCheck(check) {
    return new _ZodNumber({
      ...this._def,
      checks: [...this._def.checks, check]
    });
  }
  int(message) {
    return this._addCheck({
      kind: "int",
      message: errorUtil.toString(message)
    });
  }
  positive(message) {
    return this._addCheck({
      kind: "min",
      value: 0,
      inclusive: false,
      message: errorUtil.toString(message)
    });
  }
  negative(message) {
    return this._addCheck({
      kind: "max",
      value: 0,
      inclusive: false,
      message: errorUtil.toString(message)
    });
  }
  nonpositive(message) {
    return this._addCheck({
      kind: "max",
      value: 0,
      inclusive: true,
      message: errorUtil.toString(message)
    });
  }
  nonnegative(message) {
    return this._addCheck({
      kind: "min",
      value: 0,
      inclusive: true,
      message: errorUtil.toString(message)
    });
  }
  multipleOf(value, message) {
    return this._addCheck({
      kind: "multipleOf",
      value,
      message: errorUtil.toString(message)
    });
  }
  finite(message) {
    return this._addCheck({
      kind: "finite",
      message: errorUtil.toString(message)
    });
  }
  safe(message) {
    return this._addCheck({
      kind: "min",
      inclusive: true,
      value: Number.MIN_SAFE_INTEGER,
      message: errorUtil.toString(message)
    })._addCheck({
      kind: "max",
      inclusive: true,
      value: Number.MAX_SAFE_INTEGER,
      message: errorUtil.toString(message)
    });
  }
  get minValue() {
    let min = null;
    for (const ch of this._def.checks) {
      if (ch.kind === "min") {
        if (min === null || ch.value > min)
          min = ch.value;
      }
    }
    return min;
  }
  get maxValue() {
    let max = null;
    for (const ch of this._def.checks) {
      if (ch.kind === "max") {
        if (max === null || ch.value < max)
          max = ch.value;
      }
    }
    return max;
  }
  get isInt() {
    return !!this._def.checks.find((ch) => ch.kind === "int" || ch.kind === "multipleOf" && util.isInteger(ch.value));
  }
  get isFinite() {
    let max = null, min = null;
    for (const ch of this._def.checks) {
      if (ch.kind === "finite" || ch.kind === "int" || ch.kind === "multipleOf") {
        return true;
      } else if (ch.kind === "min") {
        if (min === null || ch.value > min)
          min = ch.value;
      } else if (ch.kind === "max") {
        if (max === null || ch.value < max)
          max = ch.value;
      }
    }
    return Number.isFinite(min) && Number.isFinite(max);
  }
};
ZodNumber.create = (params) => {
  return new ZodNumber({
    checks: [],
    typeName: ZodFirstPartyTypeKind.ZodNumber,
    coerce: (params === null || params === void 0 ? void 0 : params.coerce) || false,
    ...processCreateParams(params)
  });
};
var ZodBigInt = class _ZodBigInt extends ZodType {
  constructor() {
    super(...arguments);
    this.min = this.gte;
    this.max = this.lte;
  }
  _parse(input) {
    if (this._def.coerce) {
      input.data = BigInt(input.data);
    }
    const parsedType = this._getType(input);
    if (parsedType !== ZodParsedType.bigint) {
      const ctx2 = this._getOrReturnCtx(input);
      addIssueToContext(ctx2, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.bigint,
        received: ctx2.parsedType
      });
      return INVALID;
    }
    let ctx = void 0;
    const status = new ParseStatus();
    for (const check of this._def.checks) {
      if (check.kind === "min") {
        const tooSmall = check.inclusive ? input.data < check.value : input.data <= check.value;
        if (tooSmall) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.too_small,
            type: "bigint",
            minimum: check.value,
            inclusive: check.inclusive,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "max") {
        const tooBig = check.inclusive ? input.data > check.value : input.data >= check.value;
        if (tooBig) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.too_big,
            type: "bigint",
            maximum: check.value,
            inclusive: check.inclusive,
            message: check.message
          });
          status.dirty();
        }
      } else if (check.kind === "multipleOf") {
        if (input.data % check.value !== BigInt(0)) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.not_multiple_of,
            multipleOf: check.value,
            message: check.message
          });
          status.dirty();
        }
      } else {
        util.assertNever(check);
      }
    }
    return { status: status.value, value: input.data };
  }
  gte(value, message) {
    return this.setLimit("min", value, true, errorUtil.toString(message));
  }
  gt(value, message) {
    return this.setLimit("min", value, false, errorUtil.toString(message));
  }
  lte(value, message) {
    return this.setLimit("max", value, true, errorUtil.toString(message));
  }
  lt(value, message) {
    return this.setLimit("max", value, false, errorUtil.toString(message));
  }
  setLimit(kind, value, inclusive, message) {
    return new _ZodBigInt({
      ...this._def,
      checks: [
        ...this._def.checks,
        {
          kind,
          value,
          inclusive,
          message: errorUtil.toString(message)
        }
      ]
    });
  }
  _addCheck(check) {
    return new _ZodBigInt({
      ...this._def,
      checks: [...this._def.checks, check]
    });
  }
  positive(message) {
    return this._addCheck({
      kind: "min",
      value: BigInt(0),
      inclusive: false,
      message: errorUtil.toString(message)
    });
  }
  negative(message) {
    return this._addCheck({
      kind: "max",
      value: BigInt(0),
      inclusive: false,
      message: errorUtil.toString(message)
    });
  }
  nonpositive(message) {
    return this._addCheck({
      kind: "max",
      value: BigInt(0),
      inclusive: true,
      message: errorUtil.toString(message)
    });
  }
  nonnegative(message) {
    return this._addCheck({
      kind: "min",
      value: BigInt(0),
      inclusive: true,
      message: errorUtil.toString(message)
    });
  }
  multipleOf(value, message) {
    return this._addCheck({
      kind: "multipleOf",
      value,
      message: errorUtil.toString(message)
    });
  }
  get minValue() {
    let min = null;
    for (const ch of this._def.checks) {
      if (ch.kind === "min") {
        if (min === null || ch.value > min)
          min = ch.value;
      }
    }
    return min;
  }
  get maxValue() {
    let max = null;
    for (const ch of this._def.checks) {
      if (ch.kind === "max") {
        if (max === null || ch.value < max)
          max = ch.value;
      }
    }
    return max;
  }
};
ZodBigInt.create = (params) => {
  var _a;
  return new ZodBigInt({
    checks: [],
    typeName: ZodFirstPartyTypeKind.ZodBigInt,
    coerce: (_a = params === null || params === void 0 ? void 0 : params.coerce) !== null && _a !== void 0 ? _a : false,
    ...processCreateParams(params)
  });
};
var ZodBoolean = class extends ZodType {
  _parse(input) {
    if (this._def.coerce) {
      input.data = Boolean(input.data);
    }
    const parsedType = this._getType(input);
    if (parsedType !== ZodParsedType.boolean) {
      const ctx = this._getOrReturnCtx(input);
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.boolean,
        received: ctx.parsedType
      });
      return INVALID;
    }
    return OK(input.data);
  }
};
ZodBoolean.create = (params) => {
  return new ZodBoolean({
    typeName: ZodFirstPartyTypeKind.ZodBoolean,
    coerce: (params === null || params === void 0 ? void 0 : params.coerce) || false,
    ...processCreateParams(params)
  });
};
var ZodDate = class _ZodDate extends ZodType {
  _parse(input) {
    if (this._def.coerce) {
      input.data = new Date(input.data);
    }
    const parsedType = this._getType(input);
    if (parsedType !== ZodParsedType.date) {
      const ctx2 = this._getOrReturnCtx(input);
      addIssueToContext(ctx2, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.date,
        received: ctx2.parsedType
      });
      return INVALID;
    }
    if (isNaN(input.data.getTime())) {
      const ctx2 = this._getOrReturnCtx(input);
      addIssueToContext(ctx2, {
        code: ZodIssueCode.invalid_date
      });
      return INVALID;
    }
    const status = new ParseStatus();
    let ctx = void 0;
    for (const check of this._def.checks) {
      if (check.kind === "min") {
        if (input.data.getTime() < check.value) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.too_small,
            message: check.message,
            inclusive: true,
            exact: false,
            minimum: check.value,
            type: "date"
          });
          status.dirty();
        }
      } else if (check.kind === "max") {
        if (input.data.getTime() > check.value) {
          ctx = this._getOrReturnCtx(input, ctx);
          addIssueToContext(ctx, {
            code: ZodIssueCode.too_big,
            message: check.message,
            inclusive: true,
            exact: false,
            maximum: check.value,
            type: "date"
          });
          status.dirty();
        }
      } else {
        util.assertNever(check);
      }
    }
    return {
      status: status.value,
      value: new Date(input.data.getTime())
    };
  }
  _addCheck(check) {
    return new _ZodDate({
      ...this._def,
      checks: [...this._def.checks, check]
    });
  }
  min(minDate, message) {
    return this._addCheck({
      kind: "min",
      value: minDate.getTime(),
      message: errorUtil.toString(message)
    });
  }
  max(maxDate, message) {
    return this._addCheck({
      kind: "max",
      value: maxDate.getTime(),
      message: errorUtil.toString(message)
    });
  }
  get minDate() {
    let min = null;
    for (const ch of this._def.checks) {
      if (ch.kind === "min") {
        if (min === null || ch.value > min)
          min = ch.value;
      }
    }
    return min != null ? new Date(min) : null;
  }
  get maxDate() {
    let max = null;
    for (const ch of this._def.checks) {
      if (ch.kind === "max") {
        if (max === null || ch.value < max)
          max = ch.value;
      }
    }
    return max != null ? new Date(max) : null;
  }
};
ZodDate.create = (params) => {
  return new ZodDate({
    checks: [],
    coerce: (params === null || params === void 0 ? void 0 : params.coerce) || false,
    typeName: ZodFirstPartyTypeKind.ZodDate,
    ...processCreateParams(params)
  });
};
var ZodSymbol = class extends ZodType {
  _parse(input) {
    const parsedType = this._getType(input);
    if (parsedType !== ZodParsedType.symbol) {
      const ctx = this._getOrReturnCtx(input);
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.symbol,
        received: ctx.parsedType
      });
      return INVALID;
    }
    return OK(input.data);
  }
};
ZodSymbol.create = (params) => {
  return new ZodSymbol({
    typeName: ZodFirstPartyTypeKind.ZodSymbol,
    ...processCreateParams(params)
  });
};
var ZodUndefined = class extends ZodType {
  _parse(input) {
    const parsedType = this._getType(input);
    if (parsedType !== ZodParsedType.undefined) {
      const ctx = this._getOrReturnCtx(input);
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.undefined,
        received: ctx.parsedType
      });
      return INVALID;
    }
    return OK(input.data);
  }
};
ZodUndefined.create = (params) => {
  return new ZodUndefined({
    typeName: ZodFirstPartyTypeKind.ZodUndefined,
    ...processCreateParams(params)
  });
};
var ZodNull = class extends ZodType {
  _parse(input) {
    const parsedType = this._getType(input);
    if (parsedType !== ZodParsedType.null) {
      const ctx = this._getOrReturnCtx(input);
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.null,
        received: ctx.parsedType
      });
      return INVALID;
    }
    return OK(input.data);
  }
};
ZodNull.create = (params) => {
  return new ZodNull({
    typeName: ZodFirstPartyTypeKind.ZodNull,
    ...processCreateParams(params)
  });
};
var ZodAny = class extends ZodType {
  constructor() {
    super(...arguments);
    this._any = true;
  }
  _parse(input) {
    return OK(input.data);
  }
};
ZodAny.create = (params) => {
  return new ZodAny({
    typeName: ZodFirstPartyTypeKind.ZodAny,
    ...processCreateParams(params)
  });
};
var ZodUnknown = class extends ZodType {
  constructor() {
    super(...arguments);
    this._unknown = true;
  }
  _parse(input) {
    return OK(input.data);
  }
};
ZodUnknown.create = (params) => {
  return new ZodUnknown({
    typeName: ZodFirstPartyTypeKind.ZodUnknown,
    ...processCreateParams(params)
  });
};
var ZodNever = class extends ZodType {
  _parse(input) {
    const ctx = this._getOrReturnCtx(input);
    addIssueToContext(ctx, {
      code: ZodIssueCode.invalid_type,
      expected: ZodParsedType.never,
      received: ctx.parsedType
    });
    return INVALID;
  }
};
ZodNever.create = (params) => {
  return new ZodNever({
    typeName: ZodFirstPartyTypeKind.ZodNever,
    ...processCreateParams(params)
  });
};
var ZodVoid = class extends ZodType {
  _parse(input) {
    const parsedType = this._getType(input);
    if (parsedType !== ZodParsedType.undefined) {
      const ctx = this._getOrReturnCtx(input);
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.void,
        received: ctx.parsedType
      });
      return INVALID;
    }
    return OK(input.data);
  }
};
ZodVoid.create = (params) => {
  return new ZodVoid({
    typeName: ZodFirstPartyTypeKind.ZodVoid,
    ...processCreateParams(params)
  });
};
var ZodArray = class _ZodArray extends ZodType {
  _parse(input) {
    const { ctx, status } = this._processInputParams(input);
    const def = this._def;
    if (ctx.parsedType !== ZodParsedType.array) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.array,
        received: ctx.parsedType
      });
      return INVALID;
    }
    if (def.exactLength !== null) {
      const tooBig = ctx.data.length > def.exactLength.value;
      const tooSmall = ctx.data.length < def.exactLength.value;
      if (tooBig || tooSmall) {
        addIssueToContext(ctx, {
          code: tooBig ? ZodIssueCode.too_big : ZodIssueCode.too_small,
          minimum: tooSmall ? def.exactLength.value : void 0,
          maximum: tooBig ? def.exactLength.value : void 0,
          type: "array",
          inclusive: true,
          exact: true,
          message: def.exactLength.message
        });
        status.dirty();
      }
    }
    if (def.minLength !== null) {
      if (ctx.data.length < def.minLength.value) {
        addIssueToContext(ctx, {
          code: ZodIssueCode.too_small,
          minimum: def.minLength.value,
          type: "array",
          inclusive: true,
          exact: false,
          message: def.minLength.message
        });
        status.dirty();
      }
    }
    if (def.maxLength !== null) {
      if (ctx.data.length > def.maxLength.value) {
        addIssueToContext(ctx, {
          code: ZodIssueCode.too_big,
          maximum: def.maxLength.value,
          type: "array",
          inclusive: true,
          exact: false,
          message: def.maxLength.message
        });
        status.dirty();
      }
    }
    if (ctx.common.async) {
      return Promise.all([...ctx.data].map((item, i) => {
        return def.type._parseAsync(new ParseInputLazyPath(ctx, item, ctx.path, i));
      })).then((result2) => {
        return ParseStatus.mergeArray(status, result2);
      });
    }
    const result = [...ctx.data].map((item, i) => {
      return def.type._parseSync(new ParseInputLazyPath(ctx, item, ctx.path, i));
    });
    return ParseStatus.mergeArray(status, result);
  }
  get element() {
    return this._def.type;
  }
  min(minLength, message) {
    return new _ZodArray({
      ...this._def,
      minLength: { value: minLength, message: errorUtil.toString(message) }
    });
  }
  max(maxLength, message) {
    return new _ZodArray({
      ...this._def,
      maxLength: { value: maxLength, message: errorUtil.toString(message) }
    });
  }
  length(len, message) {
    return new _ZodArray({
      ...this._def,
      exactLength: { value: len, message: errorUtil.toString(message) }
    });
  }
  nonempty(message) {
    return this.min(1, message);
  }
};
ZodArray.create = (schema, params) => {
  return new ZodArray({
    type: schema,
    minLength: null,
    maxLength: null,
    exactLength: null,
    typeName: ZodFirstPartyTypeKind.ZodArray,
    ...processCreateParams(params)
  });
};
function deepPartialify(schema) {
  if (schema instanceof ZodObject) {
    const newShape = {};
    for (const key in schema.shape) {
      const fieldSchema = schema.shape[key];
      newShape[key] = ZodOptional.create(deepPartialify(fieldSchema));
    }
    return new ZodObject({
      ...schema._def,
      shape: () => newShape
    });
  } else if (schema instanceof ZodArray) {
    return new ZodArray({
      ...schema._def,
      type: deepPartialify(schema.element)
    });
  } else if (schema instanceof ZodOptional) {
    return ZodOptional.create(deepPartialify(schema.unwrap()));
  } else if (schema instanceof ZodNullable) {
    return ZodNullable.create(deepPartialify(schema.unwrap()));
  } else if (schema instanceof ZodTuple) {
    return ZodTuple.create(schema.items.map((item) => deepPartialify(item)));
  } else {
    return schema;
  }
}
var ZodObject = class _ZodObject extends ZodType {
  constructor() {
    super(...arguments);
    this._cached = null;
    this.nonstrict = this.passthrough;
    this.augment = this.extend;
  }
  _getCached() {
    if (this._cached !== null)
      return this._cached;
    const shape = this._def.shape();
    const keys = util.objectKeys(shape);
    return this._cached = { shape, keys };
  }
  _parse(input) {
    const parsedType = this._getType(input);
    if (parsedType !== ZodParsedType.object) {
      const ctx2 = this._getOrReturnCtx(input);
      addIssueToContext(ctx2, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.object,
        received: ctx2.parsedType
      });
      return INVALID;
    }
    const { status, ctx } = this._processInputParams(input);
    const { shape, keys: shapeKeys } = this._getCached();
    const extraKeys = [];
    if (!(this._def.catchall instanceof ZodNever && this._def.unknownKeys === "strip")) {
      for (const key in ctx.data) {
        if (!shapeKeys.includes(key)) {
          extraKeys.push(key);
        }
      }
    }
    const pairs = [];
    for (const key of shapeKeys) {
      const keyValidator = shape[key];
      const value = ctx.data[key];
      pairs.push({
        key: { status: "valid", value: key },
        value: keyValidator._parse(new ParseInputLazyPath(ctx, value, ctx.path, key)),
        alwaysSet: key in ctx.data
      });
    }
    if (this._def.catchall instanceof ZodNever) {
      const unknownKeys = this._def.unknownKeys;
      if (unknownKeys === "passthrough") {
        for (const key of extraKeys) {
          pairs.push({
            key: { status: "valid", value: key },
            value: { status: "valid", value: ctx.data[key] }
          });
        }
      } else if (unknownKeys === "strict") {
        if (extraKeys.length > 0) {
          addIssueToContext(ctx, {
            code: ZodIssueCode.unrecognized_keys,
            keys: extraKeys
          });
          status.dirty();
        }
      } else if (unknownKeys === "strip") ;
      else {
        throw new Error(`Internal ZodObject error: invalid unknownKeys value.`);
      }
    } else {
      const catchall = this._def.catchall;
      for (const key of extraKeys) {
        const value = ctx.data[key];
        pairs.push({
          key: { status: "valid", value: key },
          value: catchall._parse(
            new ParseInputLazyPath(ctx, value, ctx.path, key)
            //, ctx.child(key), value, getParsedType(value)
          ),
          alwaysSet: key in ctx.data
        });
      }
    }
    if (ctx.common.async) {
      return Promise.resolve().then(async () => {
        const syncPairs = [];
        for (const pair of pairs) {
          const key = await pair.key;
          const value = await pair.value;
          syncPairs.push({
            key,
            value,
            alwaysSet: pair.alwaysSet
          });
        }
        return syncPairs;
      }).then((syncPairs) => {
        return ParseStatus.mergeObjectSync(status, syncPairs);
      });
    } else {
      return ParseStatus.mergeObjectSync(status, pairs);
    }
  }
  get shape() {
    return this._def.shape();
  }
  strict(message) {
    errorUtil.errToObj;
    return new _ZodObject({
      ...this._def,
      unknownKeys: "strict",
      ...message !== void 0 ? {
        errorMap: (issue, ctx) => {
          var _a, _b, _c, _d;
          const defaultError = (_c = (_b = (_a = this._def).errorMap) === null || _b === void 0 ? void 0 : _b.call(_a, issue, ctx).message) !== null && _c !== void 0 ? _c : ctx.defaultError;
          if (issue.code === "unrecognized_keys")
            return {
              message: (_d = errorUtil.errToObj(message).message) !== null && _d !== void 0 ? _d : defaultError
            };
          return {
            message: defaultError
          };
        }
      } : {}
    });
  }
  strip() {
    return new _ZodObject({
      ...this._def,
      unknownKeys: "strip"
    });
  }
  passthrough() {
    return new _ZodObject({
      ...this._def,
      unknownKeys: "passthrough"
    });
  }
  // const AugmentFactory =
  //   <Def extends ZodObjectDef>(def: Def) =>
  //   <Augmentation extends ZodRawShape>(
  //     augmentation: Augmentation
  //   ): ZodObject<
  //     extendShape<ReturnType<Def["shape"]>, Augmentation>,
  //     Def["unknownKeys"],
  //     Def["catchall"]
  //   > => {
  //     return new ZodObject({
  //       ...def,
  //       shape: () => ({
  //         ...def.shape(),
  //         ...augmentation,
  //       }),
  //     }) as any;
  //   };
  extend(augmentation) {
    return new _ZodObject({
      ...this._def,
      shape: () => ({
        ...this._def.shape(),
        ...augmentation
      })
    });
  }
  /**
   * Prior to zod@1.0.12 there was a bug in the
   * inferred type of merged objects. Please
   * upgrade if you are experiencing issues.
   */
  merge(merging) {
    const merged = new _ZodObject({
      unknownKeys: merging._def.unknownKeys,
      catchall: merging._def.catchall,
      shape: () => ({
        ...this._def.shape(),
        ...merging._def.shape()
      }),
      typeName: ZodFirstPartyTypeKind.ZodObject
    });
    return merged;
  }
  // merge<
  //   Incoming extends AnyZodObject,
  //   Augmentation extends Incoming["shape"],
  //   NewOutput extends {
  //     [k in keyof Augmentation | keyof Output]: k extends keyof Augmentation
  //       ? Augmentation[k]["_output"]
  //       : k extends keyof Output
  //       ? Output[k]
  //       : never;
  //   },
  //   NewInput extends {
  //     [k in keyof Augmentation | keyof Input]: k extends keyof Augmentation
  //       ? Augmentation[k]["_input"]
  //       : k extends keyof Input
  //       ? Input[k]
  //       : never;
  //   }
  // >(
  //   merging: Incoming
  // ): ZodObject<
  //   extendShape<T, ReturnType<Incoming["_def"]["shape"]>>,
  //   Incoming["_def"]["unknownKeys"],
  //   Incoming["_def"]["catchall"],
  //   NewOutput,
  //   NewInput
  // > {
  //   const merged: any = new ZodObject({
  //     unknownKeys: merging._def.unknownKeys,
  //     catchall: merging._def.catchall,
  //     shape: () =>
  //       objectUtil.mergeShapes(this._def.shape(), merging._def.shape()),
  //     typeName: ZodFirstPartyTypeKind.ZodObject,
  //   }) as any;
  //   return merged;
  // }
  setKey(key, schema) {
    return this.augment({ [key]: schema });
  }
  // merge<Incoming extends AnyZodObject>(
  //   merging: Incoming
  // ): //ZodObject<T & Incoming["_shape"], UnknownKeys, Catchall> = (merging) => {
  // ZodObject<
  //   extendShape<T, ReturnType<Incoming["_def"]["shape"]>>,
  //   Incoming["_def"]["unknownKeys"],
  //   Incoming["_def"]["catchall"]
  // > {
  //   // const mergedShape = objectUtil.mergeShapes(
  //   //   this._def.shape(),
  //   //   merging._def.shape()
  //   // );
  //   const merged: any = new ZodObject({
  //     unknownKeys: merging._def.unknownKeys,
  //     catchall: merging._def.catchall,
  //     shape: () =>
  //       objectUtil.mergeShapes(this._def.shape(), merging._def.shape()),
  //     typeName: ZodFirstPartyTypeKind.ZodObject,
  //   }) as any;
  //   return merged;
  // }
  catchall(index) {
    return new _ZodObject({
      ...this._def,
      catchall: index
    });
  }
  pick(mask2) {
    const shape = {};
    util.objectKeys(mask2).forEach((key) => {
      if (mask2[key] && this.shape[key]) {
        shape[key] = this.shape[key];
      }
    });
    return new _ZodObject({
      ...this._def,
      shape: () => shape
    });
  }
  omit(mask2) {
    const shape = {};
    util.objectKeys(this.shape).forEach((key) => {
      if (!mask2[key]) {
        shape[key] = this.shape[key];
      }
    });
    return new _ZodObject({
      ...this._def,
      shape: () => shape
    });
  }
  /**
   * @deprecated
   */
  deepPartial() {
    return deepPartialify(this);
  }
  partial(mask2) {
    const newShape = {};
    util.objectKeys(this.shape).forEach((key) => {
      const fieldSchema = this.shape[key];
      if (mask2 && !mask2[key]) {
        newShape[key] = fieldSchema;
      } else {
        newShape[key] = fieldSchema.optional();
      }
    });
    return new _ZodObject({
      ...this._def,
      shape: () => newShape
    });
  }
  required(mask2) {
    const newShape = {};
    util.objectKeys(this.shape).forEach((key) => {
      if (mask2 && !mask2[key]) {
        newShape[key] = this.shape[key];
      } else {
        const fieldSchema = this.shape[key];
        let newField = fieldSchema;
        while (newField instanceof ZodOptional) {
          newField = newField._def.innerType;
        }
        newShape[key] = newField;
      }
    });
    return new _ZodObject({
      ...this._def,
      shape: () => newShape
    });
  }
  keyof() {
    return createZodEnum(util.objectKeys(this.shape));
  }
};
ZodObject.create = (shape, params) => {
  return new ZodObject({
    shape: () => shape,
    unknownKeys: "strip",
    catchall: ZodNever.create(),
    typeName: ZodFirstPartyTypeKind.ZodObject,
    ...processCreateParams(params)
  });
};
ZodObject.strictCreate = (shape, params) => {
  return new ZodObject({
    shape: () => shape,
    unknownKeys: "strict",
    catchall: ZodNever.create(),
    typeName: ZodFirstPartyTypeKind.ZodObject,
    ...processCreateParams(params)
  });
};
ZodObject.lazycreate = (shape, params) => {
  return new ZodObject({
    shape,
    unknownKeys: "strip",
    catchall: ZodNever.create(),
    typeName: ZodFirstPartyTypeKind.ZodObject,
    ...processCreateParams(params)
  });
};
var ZodUnion = class extends ZodType {
  _parse(input) {
    const { ctx } = this._processInputParams(input);
    const options = this._def.options;
    function handleResults(results) {
      for (const result of results) {
        if (result.result.status === "valid") {
          return result.result;
        }
      }
      for (const result of results) {
        if (result.result.status === "dirty") {
          ctx.common.issues.push(...result.ctx.common.issues);
          return result.result;
        }
      }
      const unionErrors = results.map((result) => new ZodError(result.ctx.common.issues));
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_union,
        unionErrors
      });
      return INVALID;
    }
    if (ctx.common.async) {
      return Promise.all(options.map(async (option) => {
        const childCtx = {
          ...ctx,
          common: {
            ...ctx.common,
            issues: []
          },
          parent: null
        };
        return {
          result: await option._parseAsync({
            data: ctx.data,
            path: ctx.path,
            parent: childCtx
          }),
          ctx: childCtx
        };
      })).then(handleResults);
    } else {
      let dirty = void 0;
      const issues = [];
      for (const option of options) {
        const childCtx = {
          ...ctx,
          common: {
            ...ctx.common,
            issues: []
          },
          parent: null
        };
        const result = option._parseSync({
          data: ctx.data,
          path: ctx.path,
          parent: childCtx
        });
        if (result.status === "valid") {
          return result;
        } else if (result.status === "dirty" && !dirty) {
          dirty = { result, ctx: childCtx };
        }
        if (childCtx.common.issues.length) {
          issues.push(childCtx.common.issues);
        }
      }
      if (dirty) {
        ctx.common.issues.push(...dirty.ctx.common.issues);
        return dirty.result;
      }
      const unionErrors = issues.map((issues2) => new ZodError(issues2));
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_union,
        unionErrors
      });
      return INVALID;
    }
  }
  get options() {
    return this._def.options;
  }
};
ZodUnion.create = (types, params) => {
  return new ZodUnion({
    options: types,
    typeName: ZodFirstPartyTypeKind.ZodUnion,
    ...processCreateParams(params)
  });
};
var getDiscriminator = (type) => {
  if (type instanceof ZodLazy) {
    return getDiscriminator(type.schema);
  } else if (type instanceof ZodEffects) {
    return getDiscriminator(type.innerType());
  } else if (type instanceof ZodLiteral) {
    return [type.value];
  } else if (type instanceof ZodEnum) {
    return type.options;
  } else if (type instanceof ZodNativeEnum) {
    return util.objectValues(type.enum);
  } else if (type instanceof ZodDefault) {
    return getDiscriminator(type._def.innerType);
  } else if (type instanceof ZodUndefined) {
    return [void 0];
  } else if (type instanceof ZodNull) {
    return [null];
  } else if (type instanceof ZodOptional) {
    return [void 0, ...getDiscriminator(type.unwrap())];
  } else if (type instanceof ZodNullable) {
    return [null, ...getDiscriminator(type.unwrap())];
  } else if (type instanceof ZodBranded) {
    return getDiscriminator(type.unwrap());
  } else if (type instanceof ZodReadonly) {
    return getDiscriminator(type.unwrap());
  } else if (type instanceof ZodCatch) {
    return getDiscriminator(type._def.innerType);
  } else {
    return [];
  }
};
var ZodDiscriminatedUnion = class _ZodDiscriminatedUnion extends ZodType {
  _parse(input) {
    const { ctx } = this._processInputParams(input);
    if (ctx.parsedType !== ZodParsedType.object) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.object,
        received: ctx.parsedType
      });
      return INVALID;
    }
    const discriminator = this.discriminator;
    const discriminatorValue = ctx.data[discriminator];
    const option = this.optionsMap.get(discriminatorValue);
    if (!option) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_union_discriminator,
        options: Array.from(this.optionsMap.keys()),
        path: [discriminator]
      });
      return INVALID;
    }
    if (ctx.common.async) {
      return option._parseAsync({
        data: ctx.data,
        path: ctx.path,
        parent: ctx
      });
    } else {
      return option._parseSync({
        data: ctx.data,
        path: ctx.path,
        parent: ctx
      });
    }
  }
  get discriminator() {
    return this._def.discriminator;
  }
  get options() {
    return this._def.options;
  }
  get optionsMap() {
    return this._def.optionsMap;
  }
  /**
   * The constructor of the discriminated union schema. Its behaviour is very similar to that of the normal z.union() constructor.
   * However, it only allows a union of objects, all of which need to share a discriminator property. This property must
   * have a different value for each object in the union.
   * @param discriminator the name of the discriminator property
   * @param types an array of object schemas
   * @param params
   */
  static create(discriminator, options, params) {
    const optionsMap = /* @__PURE__ */ new Map();
    for (const type of options) {
      const discriminatorValues = getDiscriminator(type.shape[discriminator]);
      if (!discriminatorValues.length) {
        throw new Error(`A discriminator value for key \`${discriminator}\` could not be extracted from all schema options`);
      }
      for (const value of discriminatorValues) {
        if (optionsMap.has(value)) {
          throw new Error(`Discriminator property ${String(discriminator)} has duplicate value ${String(value)}`);
        }
        optionsMap.set(value, type);
      }
    }
    return new _ZodDiscriminatedUnion({
      typeName: ZodFirstPartyTypeKind.ZodDiscriminatedUnion,
      discriminator,
      options,
      optionsMap,
      ...processCreateParams(params)
    });
  }
};
function mergeValues(a, b) {
  const aType = getParsedType(a);
  const bType = getParsedType(b);
  if (a === b) {
    return { valid: true, data: a };
  } else if (aType === ZodParsedType.object && bType === ZodParsedType.object) {
    const bKeys = util.objectKeys(b);
    const sharedKeys = util.objectKeys(a).filter((key) => bKeys.indexOf(key) !== -1);
    const newObj = { ...a, ...b };
    for (const key of sharedKeys) {
      const sharedValue = mergeValues(a[key], b[key]);
      if (!sharedValue.valid) {
        return { valid: false };
      }
      newObj[key] = sharedValue.data;
    }
    return { valid: true, data: newObj };
  } else if (aType === ZodParsedType.array && bType === ZodParsedType.array) {
    if (a.length !== b.length) {
      return { valid: false };
    }
    const newArray = [];
    for (let index = 0; index < a.length; index++) {
      const itemA = a[index];
      const itemB = b[index];
      const sharedValue = mergeValues(itemA, itemB);
      if (!sharedValue.valid) {
        return { valid: false };
      }
      newArray.push(sharedValue.data);
    }
    return { valid: true, data: newArray };
  } else if (aType === ZodParsedType.date && bType === ZodParsedType.date && +a === +b) {
    return { valid: true, data: a };
  } else {
    return { valid: false };
  }
}
var ZodIntersection = class extends ZodType {
  _parse(input) {
    const { status, ctx } = this._processInputParams(input);
    const handleParsed = (parsedLeft, parsedRight) => {
      if (isAborted2(parsedLeft) || isAborted2(parsedRight)) {
        return INVALID;
      }
      const merged = mergeValues(parsedLeft.value, parsedRight.value);
      if (!merged.valid) {
        addIssueToContext(ctx, {
          code: ZodIssueCode.invalid_intersection_types
        });
        return INVALID;
      }
      if (isDirty(parsedLeft) || isDirty(parsedRight)) {
        status.dirty();
      }
      return { status: status.value, value: merged.data };
    };
    if (ctx.common.async) {
      return Promise.all([
        this._def.left._parseAsync({
          data: ctx.data,
          path: ctx.path,
          parent: ctx
        }),
        this._def.right._parseAsync({
          data: ctx.data,
          path: ctx.path,
          parent: ctx
        })
      ]).then(([left, right]) => handleParsed(left, right));
    } else {
      return handleParsed(this._def.left._parseSync({
        data: ctx.data,
        path: ctx.path,
        parent: ctx
      }), this._def.right._parseSync({
        data: ctx.data,
        path: ctx.path,
        parent: ctx
      }));
    }
  }
};
ZodIntersection.create = (left, right, params) => {
  return new ZodIntersection({
    left,
    right,
    typeName: ZodFirstPartyTypeKind.ZodIntersection,
    ...processCreateParams(params)
  });
};
var ZodTuple = class _ZodTuple extends ZodType {
  _parse(input) {
    const { status, ctx } = this._processInputParams(input);
    if (ctx.parsedType !== ZodParsedType.array) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.array,
        received: ctx.parsedType
      });
      return INVALID;
    }
    if (ctx.data.length < this._def.items.length) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.too_small,
        minimum: this._def.items.length,
        inclusive: true,
        exact: false,
        type: "array"
      });
      return INVALID;
    }
    const rest = this._def.rest;
    if (!rest && ctx.data.length > this._def.items.length) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.too_big,
        maximum: this._def.items.length,
        inclusive: true,
        exact: false,
        type: "array"
      });
      status.dirty();
    }
    const items = [...ctx.data].map((item, itemIndex) => {
      const schema = this._def.items[itemIndex] || this._def.rest;
      if (!schema)
        return null;
      return schema._parse(new ParseInputLazyPath(ctx, item, ctx.path, itemIndex));
    }).filter((x) => !!x);
    if (ctx.common.async) {
      return Promise.all(items).then((results) => {
        return ParseStatus.mergeArray(status, results);
      });
    } else {
      return ParseStatus.mergeArray(status, items);
    }
  }
  get items() {
    return this._def.items;
  }
  rest(rest) {
    return new _ZodTuple({
      ...this._def,
      rest
    });
  }
};
ZodTuple.create = (schemas, params) => {
  if (!Array.isArray(schemas)) {
    throw new Error("You must pass an array of schemas to z.tuple([ ... ])");
  }
  return new ZodTuple({
    items: schemas,
    typeName: ZodFirstPartyTypeKind.ZodTuple,
    rest: null,
    ...processCreateParams(params)
  });
};
var ZodRecord = class _ZodRecord extends ZodType {
  get keySchema() {
    return this._def.keyType;
  }
  get valueSchema() {
    return this._def.valueType;
  }
  _parse(input) {
    const { status, ctx } = this._processInputParams(input);
    if (ctx.parsedType !== ZodParsedType.object) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.object,
        received: ctx.parsedType
      });
      return INVALID;
    }
    const pairs = [];
    const keyType = this._def.keyType;
    const valueType = this._def.valueType;
    for (const key in ctx.data) {
      pairs.push({
        key: keyType._parse(new ParseInputLazyPath(ctx, key, ctx.path, key)),
        value: valueType._parse(new ParseInputLazyPath(ctx, ctx.data[key], ctx.path, key)),
        alwaysSet: key in ctx.data
      });
    }
    if (ctx.common.async) {
      return ParseStatus.mergeObjectAsync(status, pairs);
    } else {
      return ParseStatus.mergeObjectSync(status, pairs);
    }
  }
  get element() {
    return this._def.valueType;
  }
  static create(first, second, third) {
    if (second instanceof ZodType) {
      return new _ZodRecord({
        keyType: first,
        valueType: second,
        typeName: ZodFirstPartyTypeKind.ZodRecord,
        ...processCreateParams(third)
      });
    }
    return new _ZodRecord({
      keyType: ZodString.create(),
      valueType: first,
      typeName: ZodFirstPartyTypeKind.ZodRecord,
      ...processCreateParams(second)
    });
  }
};
var ZodMap = class extends ZodType {
  get keySchema() {
    return this._def.keyType;
  }
  get valueSchema() {
    return this._def.valueType;
  }
  _parse(input) {
    const { status, ctx } = this._processInputParams(input);
    if (ctx.parsedType !== ZodParsedType.map) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.map,
        received: ctx.parsedType
      });
      return INVALID;
    }
    const keyType = this._def.keyType;
    const valueType = this._def.valueType;
    const pairs = [...ctx.data.entries()].map(([key, value], index) => {
      return {
        key: keyType._parse(new ParseInputLazyPath(ctx, key, ctx.path, [index, "key"])),
        value: valueType._parse(new ParseInputLazyPath(ctx, value, ctx.path, [index, "value"]))
      };
    });
    if (ctx.common.async) {
      const finalMap = /* @__PURE__ */ new Map();
      return Promise.resolve().then(async () => {
        for (const pair of pairs) {
          const key = await pair.key;
          const value = await pair.value;
          if (key.status === "aborted" || value.status === "aborted") {
            return INVALID;
          }
          if (key.status === "dirty" || value.status === "dirty") {
            status.dirty();
          }
          finalMap.set(key.value, value.value);
        }
        return { status: status.value, value: finalMap };
      });
    } else {
      const finalMap = /* @__PURE__ */ new Map();
      for (const pair of pairs) {
        const key = pair.key;
        const value = pair.value;
        if (key.status === "aborted" || value.status === "aborted") {
          return INVALID;
        }
        if (key.status === "dirty" || value.status === "dirty") {
          status.dirty();
        }
        finalMap.set(key.value, value.value);
      }
      return { status: status.value, value: finalMap };
    }
  }
};
ZodMap.create = (keyType, valueType, params) => {
  return new ZodMap({
    valueType,
    keyType,
    typeName: ZodFirstPartyTypeKind.ZodMap,
    ...processCreateParams(params)
  });
};
var ZodSet = class _ZodSet extends ZodType {
  _parse(input) {
    const { status, ctx } = this._processInputParams(input);
    if (ctx.parsedType !== ZodParsedType.set) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.set,
        received: ctx.parsedType
      });
      return INVALID;
    }
    const def = this._def;
    if (def.minSize !== null) {
      if (ctx.data.size < def.minSize.value) {
        addIssueToContext(ctx, {
          code: ZodIssueCode.too_small,
          minimum: def.minSize.value,
          type: "set",
          inclusive: true,
          exact: false,
          message: def.minSize.message
        });
        status.dirty();
      }
    }
    if (def.maxSize !== null) {
      if (ctx.data.size > def.maxSize.value) {
        addIssueToContext(ctx, {
          code: ZodIssueCode.too_big,
          maximum: def.maxSize.value,
          type: "set",
          inclusive: true,
          exact: false,
          message: def.maxSize.message
        });
        status.dirty();
      }
    }
    const valueType = this._def.valueType;
    function finalizeSet(elements2) {
      const parsedSet = /* @__PURE__ */ new Set();
      for (const element of elements2) {
        if (element.status === "aborted")
          return INVALID;
        if (element.status === "dirty")
          status.dirty();
        parsedSet.add(element.value);
      }
      return { status: status.value, value: parsedSet };
    }
    const elements = [...ctx.data.values()].map((item, i) => valueType._parse(new ParseInputLazyPath(ctx, item, ctx.path, i)));
    if (ctx.common.async) {
      return Promise.all(elements).then((elements2) => finalizeSet(elements2));
    } else {
      return finalizeSet(elements);
    }
  }
  min(minSize, message) {
    return new _ZodSet({
      ...this._def,
      minSize: { value: minSize, message: errorUtil.toString(message) }
    });
  }
  max(maxSize, message) {
    return new _ZodSet({
      ...this._def,
      maxSize: { value: maxSize, message: errorUtil.toString(message) }
    });
  }
  size(size, message) {
    return this.min(size, message).max(size, message);
  }
  nonempty(message) {
    return this.min(1, message);
  }
};
ZodSet.create = (valueType, params) => {
  return new ZodSet({
    valueType,
    minSize: null,
    maxSize: null,
    typeName: ZodFirstPartyTypeKind.ZodSet,
    ...processCreateParams(params)
  });
};
var ZodFunction = class _ZodFunction extends ZodType {
  constructor() {
    super(...arguments);
    this.validate = this.implement;
  }
  _parse(input) {
    const { ctx } = this._processInputParams(input);
    if (ctx.parsedType !== ZodParsedType.function) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.function,
        received: ctx.parsedType
      });
      return INVALID;
    }
    function makeArgsIssue(args, error) {
      return makeIssue({
        data: args,
        path: ctx.path,
        errorMaps: [
          ctx.common.contextualErrorMap,
          ctx.schemaErrorMap,
          getErrorMap(),
          errorMap
        ].filter((x) => !!x),
        issueData: {
          code: ZodIssueCode.invalid_arguments,
          argumentsError: error
        }
      });
    }
    function makeReturnsIssue(returns, error) {
      return makeIssue({
        data: returns,
        path: ctx.path,
        errorMaps: [
          ctx.common.contextualErrorMap,
          ctx.schemaErrorMap,
          getErrorMap(),
          errorMap
        ].filter((x) => !!x),
        issueData: {
          code: ZodIssueCode.invalid_return_type,
          returnTypeError: error
        }
      });
    }
    const params = { errorMap: ctx.common.contextualErrorMap };
    const fn = ctx.data;
    if (this._def.returns instanceof ZodPromise) {
      const me = this;
      return OK(async function(...args) {
        const error = new ZodError([]);
        const parsedArgs = await me._def.args.parseAsync(args, params).catch((e) => {
          error.addIssue(makeArgsIssue(args, e));
          throw error;
        });
        const result = await Reflect.apply(fn, this, parsedArgs);
        const parsedReturns = await me._def.returns._def.type.parseAsync(result, params).catch((e) => {
          error.addIssue(makeReturnsIssue(result, e));
          throw error;
        });
        return parsedReturns;
      });
    } else {
      const me = this;
      return OK(function(...args) {
        const parsedArgs = me._def.args.safeParse(args, params);
        if (!parsedArgs.success) {
          throw new ZodError([makeArgsIssue(args, parsedArgs.error)]);
        }
        const result = Reflect.apply(fn, this, parsedArgs.data);
        const parsedReturns = me._def.returns.safeParse(result, params);
        if (!parsedReturns.success) {
          throw new ZodError([makeReturnsIssue(result, parsedReturns.error)]);
        }
        return parsedReturns.data;
      });
    }
  }
  parameters() {
    return this._def.args;
  }
  returnType() {
    return this._def.returns;
  }
  args(...items) {
    return new _ZodFunction({
      ...this._def,
      args: ZodTuple.create(items).rest(ZodUnknown.create())
    });
  }
  returns(returnType) {
    return new _ZodFunction({
      ...this._def,
      returns: returnType
    });
  }
  implement(func) {
    const validatedFunc = this.parse(func);
    return validatedFunc;
  }
  strictImplement(func) {
    const validatedFunc = this.parse(func);
    return validatedFunc;
  }
  static create(args, returns, params) {
    return new _ZodFunction({
      args: args ? args : ZodTuple.create([]).rest(ZodUnknown.create()),
      returns: returns || ZodUnknown.create(),
      typeName: ZodFirstPartyTypeKind.ZodFunction,
      ...processCreateParams(params)
    });
  }
};
var ZodLazy = class extends ZodType {
  get schema() {
    return this._def.getter();
  }
  _parse(input) {
    const { ctx } = this._processInputParams(input);
    const lazySchema = this._def.getter();
    return lazySchema._parse({ data: ctx.data, path: ctx.path, parent: ctx });
  }
};
ZodLazy.create = (getter, params) => {
  return new ZodLazy({
    getter,
    typeName: ZodFirstPartyTypeKind.ZodLazy,
    ...processCreateParams(params)
  });
};
var ZodLiteral = class extends ZodType {
  _parse(input) {
    if (input.data !== this._def.value) {
      const ctx = this._getOrReturnCtx(input);
      addIssueToContext(ctx, {
        received: ctx.data,
        code: ZodIssueCode.invalid_literal,
        expected: this._def.value
      });
      return INVALID;
    }
    return { status: "valid", value: input.data };
  }
  get value() {
    return this._def.value;
  }
};
ZodLiteral.create = (value, params) => {
  return new ZodLiteral({
    value,
    typeName: ZodFirstPartyTypeKind.ZodLiteral,
    ...processCreateParams(params)
  });
};
function createZodEnum(values, params) {
  return new ZodEnum({
    values,
    typeName: ZodFirstPartyTypeKind.ZodEnum,
    ...processCreateParams(params)
  });
}
var ZodEnum = class _ZodEnum extends ZodType {
  constructor() {
    super(...arguments);
    _ZodEnum_cache.set(this, void 0);
  }
  _parse(input) {
    if (typeof input.data !== "string") {
      const ctx = this._getOrReturnCtx(input);
      const expectedValues = this._def.values;
      addIssueToContext(ctx, {
        expected: util.joinValues(expectedValues),
        received: ctx.parsedType,
        code: ZodIssueCode.invalid_type
      });
      return INVALID;
    }
    if (!__classPrivateFieldGet(this, _ZodEnum_cache, "f")) {
      __classPrivateFieldSet(this, _ZodEnum_cache, new Set(this._def.values), "f");
    }
    if (!__classPrivateFieldGet(this, _ZodEnum_cache, "f").has(input.data)) {
      const ctx = this._getOrReturnCtx(input);
      const expectedValues = this._def.values;
      addIssueToContext(ctx, {
        received: ctx.data,
        code: ZodIssueCode.invalid_enum_value,
        options: expectedValues
      });
      return INVALID;
    }
    return OK(input.data);
  }
  get options() {
    return this._def.values;
  }
  get enum() {
    const enumValues = {};
    for (const val of this._def.values) {
      enumValues[val] = val;
    }
    return enumValues;
  }
  get Values() {
    const enumValues = {};
    for (const val of this._def.values) {
      enumValues[val] = val;
    }
    return enumValues;
  }
  get Enum() {
    const enumValues = {};
    for (const val of this._def.values) {
      enumValues[val] = val;
    }
    return enumValues;
  }
  extract(values, newDef = this._def) {
    return _ZodEnum.create(values, {
      ...this._def,
      ...newDef
    });
  }
  exclude(values, newDef = this._def) {
    return _ZodEnum.create(this.options.filter((opt) => !values.includes(opt)), {
      ...this._def,
      ...newDef
    });
  }
};
_ZodEnum_cache = /* @__PURE__ */ new WeakMap();
ZodEnum.create = createZodEnum;
var ZodNativeEnum = class extends ZodType {
  constructor() {
    super(...arguments);
    _ZodNativeEnum_cache.set(this, void 0);
  }
  _parse(input) {
    const nativeEnumValues = util.getValidEnumValues(this._def.values);
    const ctx = this._getOrReturnCtx(input);
    if (ctx.parsedType !== ZodParsedType.string && ctx.parsedType !== ZodParsedType.number) {
      const expectedValues = util.objectValues(nativeEnumValues);
      addIssueToContext(ctx, {
        expected: util.joinValues(expectedValues),
        received: ctx.parsedType,
        code: ZodIssueCode.invalid_type
      });
      return INVALID;
    }
    if (!__classPrivateFieldGet(this, _ZodNativeEnum_cache, "f")) {
      __classPrivateFieldSet(this, _ZodNativeEnum_cache, new Set(util.getValidEnumValues(this._def.values)), "f");
    }
    if (!__classPrivateFieldGet(this, _ZodNativeEnum_cache, "f").has(input.data)) {
      const expectedValues = util.objectValues(nativeEnumValues);
      addIssueToContext(ctx, {
        received: ctx.data,
        code: ZodIssueCode.invalid_enum_value,
        options: expectedValues
      });
      return INVALID;
    }
    return OK(input.data);
  }
  get enum() {
    return this._def.values;
  }
};
_ZodNativeEnum_cache = /* @__PURE__ */ new WeakMap();
ZodNativeEnum.create = (values, params) => {
  return new ZodNativeEnum({
    values,
    typeName: ZodFirstPartyTypeKind.ZodNativeEnum,
    ...processCreateParams(params)
  });
};
var ZodPromise = class extends ZodType {
  unwrap() {
    return this._def.type;
  }
  _parse(input) {
    const { ctx } = this._processInputParams(input);
    if (ctx.parsedType !== ZodParsedType.promise && ctx.common.async === false) {
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.promise,
        received: ctx.parsedType
      });
      return INVALID;
    }
    const promisified = ctx.parsedType === ZodParsedType.promise ? ctx.data : Promise.resolve(ctx.data);
    return OK(promisified.then((data) => {
      return this._def.type.parseAsync(data, {
        path: ctx.path,
        errorMap: ctx.common.contextualErrorMap
      });
    }));
  }
};
ZodPromise.create = (schema, params) => {
  return new ZodPromise({
    type: schema,
    typeName: ZodFirstPartyTypeKind.ZodPromise,
    ...processCreateParams(params)
  });
};
var ZodEffects = class extends ZodType {
  innerType() {
    return this._def.schema;
  }
  sourceType() {
    return this._def.schema._def.typeName === ZodFirstPartyTypeKind.ZodEffects ? this._def.schema.sourceType() : this._def.schema;
  }
  _parse(input) {
    const { status, ctx } = this._processInputParams(input);
    const effect = this._def.effect || null;
    const checkCtx = {
      addIssue: (arg) => {
        addIssueToContext(ctx, arg);
        if (arg.fatal) {
          status.abort();
        } else {
          status.dirty();
        }
      },
      get path() {
        return ctx.path;
      }
    };
    checkCtx.addIssue = checkCtx.addIssue.bind(checkCtx);
    if (effect.type === "preprocess") {
      const processed = effect.transform(ctx.data, checkCtx);
      if (ctx.common.async) {
        return Promise.resolve(processed).then(async (processed2) => {
          if (status.value === "aborted")
            return INVALID;
          const result = await this._def.schema._parseAsync({
            data: processed2,
            path: ctx.path,
            parent: ctx
          });
          if (result.status === "aborted")
            return INVALID;
          if (result.status === "dirty")
            return DIRTY(result.value);
          if (status.value === "dirty")
            return DIRTY(result.value);
          return result;
        });
      } else {
        if (status.value === "aborted")
          return INVALID;
        const result = this._def.schema._parseSync({
          data: processed,
          path: ctx.path,
          parent: ctx
        });
        if (result.status === "aborted")
          return INVALID;
        if (result.status === "dirty")
          return DIRTY(result.value);
        if (status.value === "dirty")
          return DIRTY(result.value);
        return result;
      }
    }
    if (effect.type === "refinement") {
      const executeRefinement = (acc) => {
        const result = effect.refinement(acc, checkCtx);
        if (ctx.common.async) {
          return Promise.resolve(result);
        }
        if (result instanceof Promise) {
          throw new Error("Async refinement encountered during synchronous parse operation. Use .parseAsync instead.");
        }
        return acc;
      };
      if (ctx.common.async === false) {
        const inner = this._def.schema._parseSync({
          data: ctx.data,
          path: ctx.path,
          parent: ctx
        });
        if (inner.status === "aborted")
          return INVALID;
        if (inner.status === "dirty")
          status.dirty();
        executeRefinement(inner.value);
        return { status: status.value, value: inner.value };
      } else {
        return this._def.schema._parseAsync({ data: ctx.data, path: ctx.path, parent: ctx }).then((inner) => {
          if (inner.status === "aborted")
            return INVALID;
          if (inner.status === "dirty")
            status.dirty();
          return executeRefinement(inner.value).then(() => {
            return { status: status.value, value: inner.value };
          });
        });
      }
    }
    if (effect.type === "transform") {
      if (ctx.common.async === false) {
        const base = this._def.schema._parseSync({
          data: ctx.data,
          path: ctx.path,
          parent: ctx
        });
        if (!isValid(base))
          return base;
        const result = effect.transform(base.value, checkCtx);
        if (result instanceof Promise) {
          throw new Error(`Asynchronous transform encountered during synchronous parse operation. Use .parseAsync instead.`);
        }
        return { status: status.value, value: result };
      } else {
        return this._def.schema._parseAsync({ data: ctx.data, path: ctx.path, parent: ctx }).then((base) => {
          if (!isValid(base))
            return base;
          return Promise.resolve(effect.transform(base.value, checkCtx)).then((result) => ({ status: status.value, value: result }));
        });
      }
    }
    util.assertNever(effect);
  }
};
ZodEffects.create = (schema, effect, params) => {
  return new ZodEffects({
    schema,
    typeName: ZodFirstPartyTypeKind.ZodEffects,
    effect,
    ...processCreateParams(params)
  });
};
ZodEffects.createWithPreprocess = (preprocess, schema, params) => {
  return new ZodEffects({
    schema,
    effect: { type: "preprocess", transform: preprocess },
    typeName: ZodFirstPartyTypeKind.ZodEffects,
    ...processCreateParams(params)
  });
};
var ZodOptional = class extends ZodType {
  _parse(input) {
    const parsedType = this._getType(input);
    if (parsedType === ZodParsedType.undefined) {
      return OK(void 0);
    }
    return this._def.innerType._parse(input);
  }
  unwrap() {
    return this._def.innerType;
  }
};
ZodOptional.create = (type, params) => {
  return new ZodOptional({
    innerType: type,
    typeName: ZodFirstPartyTypeKind.ZodOptional,
    ...processCreateParams(params)
  });
};
var ZodNullable = class extends ZodType {
  _parse(input) {
    const parsedType = this._getType(input);
    if (parsedType === ZodParsedType.null) {
      return OK(null);
    }
    return this._def.innerType._parse(input);
  }
  unwrap() {
    return this._def.innerType;
  }
};
ZodNullable.create = (type, params) => {
  return new ZodNullable({
    innerType: type,
    typeName: ZodFirstPartyTypeKind.ZodNullable,
    ...processCreateParams(params)
  });
};
var ZodDefault = class extends ZodType {
  _parse(input) {
    const { ctx } = this._processInputParams(input);
    let data = ctx.data;
    if (ctx.parsedType === ZodParsedType.undefined) {
      data = this._def.defaultValue();
    }
    return this._def.innerType._parse({
      data,
      path: ctx.path,
      parent: ctx
    });
  }
  removeDefault() {
    return this._def.innerType;
  }
};
ZodDefault.create = (type, params) => {
  return new ZodDefault({
    innerType: type,
    typeName: ZodFirstPartyTypeKind.ZodDefault,
    defaultValue: typeof params.default === "function" ? params.default : () => params.default,
    ...processCreateParams(params)
  });
};
var ZodCatch = class extends ZodType {
  _parse(input) {
    const { ctx } = this._processInputParams(input);
    const newCtx = {
      ...ctx,
      common: {
        ...ctx.common,
        issues: []
      }
    };
    const result = this._def.innerType._parse({
      data: newCtx.data,
      path: newCtx.path,
      parent: {
        ...newCtx
      }
    });
    if (isAsync(result)) {
      return result.then((result2) => {
        return {
          status: "valid",
          value: result2.status === "valid" ? result2.value : this._def.catchValue({
            get error() {
              return new ZodError(newCtx.common.issues);
            },
            input: newCtx.data
          })
        };
      });
    } else {
      return {
        status: "valid",
        value: result.status === "valid" ? result.value : this._def.catchValue({
          get error() {
            return new ZodError(newCtx.common.issues);
          },
          input: newCtx.data
        })
      };
    }
  }
  removeCatch() {
    return this._def.innerType;
  }
};
ZodCatch.create = (type, params) => {
  return new ZodCatch({
    innerType: type,
    typeName: ZodFirstPartyTypeKind.ZodCatch,
    catchValue: typeof params.catch === "function" ? params.catch : () => params.catch,
    ...processCreateParams(params)
  });
};
var ZodNaN = class extends ZodType {
  _parse(input) {
    const parsedType = this._getType(input);
    if (parsedType !== ZodParsedType.nan) {
      const ctx = this._getOrReturnCtx(input);
      addIssueToContext(ctx, {
        code: ZodIssueCode.invalid_type,
        expected: ZodParsedType.nan,
        received: ctx.parsedType
      });
      return INVALID;
    }
    return { status: "valid", value: input.data };
  }
};
ZodNaN.create = (params) => {
  return new ZodNaN({
    typeName: ZodFirstPartyTypeKind.ZodNaN,
    ...processCreateParams(params)
  });
};
var BRAND = Symbol("zod_brand");
var ZodBranded = class extends ZodType {
  _parse(input) {
    const { ctx } = this._processInputParams(input);
    const data = ctx.data;
    return this._def.type._parse({
      data,
      path: ctx.path,
      parent: ctx
    });
  }
  unwrap() {
    return this._def.type;
  }
};
var ZodPipeline = class _ZodPipeline extends ZodType {
  _parse(input) {
    const { status, ctx } = this._processInputParams(input);
    if (ctx.common.async) {
      const handleAsync = async () => {
        const inResult = await this._def.in._parseAsync({
          data: ctx.data,
          path: ctx.path,
          parent: ctx
        });
        if (inResult.status === "aborted")
          return INVALID;
        if (inResult.status === "dirty") {
          status.dirty();
          return DIRTY(inResult.value);
        } else {
          return this._def.out._parseAsync({
            data: inResult.value,
            path: ctx.path,
            parent: ctx
          });
        }
      };
      return handleAsync();
    } else {
      const inResult = this._def.in._parseSync({
        data: ctx.data,
        path: ctx.path,
        parent: ctx
      });
      if (inResult.status === "aborted")
        return INVALID;
      if (inResult.status === "dirty") {
        status.dirty();
        return {
          status: "dirty",
          value: inResult.value
        };
      } else {
        return this._def.out._parseSync({
          data: inResult.value,
          path: ctx.path,
          parent: ctx
        });
      }
    }
  }
  static create(a, b) {
    return new _ZodPipeline({
      in: a,
      out: b,
      typeName: ZodFirstPartyTypeKind.ZodPipeline
    });
  }
};
var ZodReadonly = class extends ZodType {
  _parse(input) {
    const result = this._def.innerType._parse(input);
    if (isValid(result)) {
      result.value = Object.freeze(result.value);
    }
    return result;
  }
  unwrap() {
    return this._def.innerType;
  }
};
ZodReadonly.create = (type, params) => {
  return new ZodReadonly({
    innerType: type,
    typeName: ZodFirstPartyTypeKind.ZodReadonly,
    ...processCreateParams(params)
  });
};
function custom(check, params = {}, fatal) {
  if (check)
    return ZodAny.create().superRefine((data, ctx) => {
      var _a, _b;
      if (!check(data)) {
        const p = typeof params === "function" ? params(data) : typeof params === "string" ? { message: params } : params;
        const _fatal = (_b = (_a = p.fatal) !== null && _a !== void 0 ? _a : fatal) !== null && _b !== void 0 ? _b : true;
        const p2 = typeof p === "string" ? { message: p } : p;
        ctx.addIssue({ code: "custom", ...p2, fatal: _fatal });
      }
    });
  return ZodAny.create();
}
var late = {
  object: ZodObject.lazycreate
};
var ZodFirstPartyTypeKind;
(function(ZodFirstPartyTypeKind2) {
  ZodFirstPartyTypeKind2["ZodString"] = "ZodString";
  ZodFirstPartyTypeKind2["ZodNumber"] = "ZodNumber";
  ZodFirstPartyTypeKind2["ZodNaN"] = "ZodNaN";
  ZodFirstPartyTypeKind2["ZodBigInt"] = "ZodBigInt";
  ZodFirstPartyTypeKind2["ZodBoolean"] = "ZodBoolean";
  ZodFirstPartyTypeKind2["ZodDate"] = "ZodDate";
  ZodFirstPartyTypeKind2["ZodSymbol"] = "ZodSymbol";
  ZodFirstPartyTypeKind2["ZodUndefined"] = "ZodUndefined";
  ZodFirstPartyTypeKind2["ZodNull"] = "ZodNull";
  ZodFirstPartyTypeKind2["ZodAny"] = "ZodAny";
  ZodFirstPartyTypeKind2["ZodUnknown"] = "ZodUnknown";
  ZodFirstPartyTypeKind2["ZodNever"] = "ZodNever";
  ZodFirstPartyTypeKind2["ZodVoid"] = "ZodVoid";
  ZodFirstPartyTypeKind2["ZodArray"] = "ZodArray";
  ZodFirstPartyTypeKind2["ZodObject"] = "ZodObject";
  ZodFirstPartyTypeKind2["ZodUnion"] = "ZodUnion";
  ZodFirstPartyTypeKind2["ZodDiscriminatedUnion"] = "ZodDiscriminatedUnion";
  ZodFirstPartyTypeKind2["ZodIntersection"] = "ZodIntersection";
  ZodFirstPartyTypeKind2["ZodTuple"] = "ZodTuple";
  ZodFirstPartyTypeKind2["ZodRecord"] = "ZodRecord";
  ZodFirstPartyTypeKind2["ZodMap"] = "ZodMap";
  ZodFirstPartyTypeKind2["ZodSet"] = "ZodSet";
  ZodFirstPartyTypeKind2["ZodFunction"] = "ZodFunction";
  ZodFirstPartyTypeKind2["ZodLazy"] = "ZodLazy";
  ZodFirstPartyTypeKind2["ZodLiteral"] = "ZodLiteral";
  ZodFirstPartyTypeKind2["ZodEnum"] = "ZodEnum";
  ZodFirstPartyTypeKind2["ZodEffects"] = "ZodEffects";
  ZodFirstPartyTypeKind2["ZodNativeEnum"] = "ZodNativeEnum";
  ZodFirstPartyTypeKind2["ZodOptional"] = "ZodOptional";
  ZodFirstPartyTypeKind2["ZodNullable"] = "ZodNullable";
  ZodFirstPartyTypeKind2["ZodDefault"] = "ZodDefault";
  ZodFirstPartyTypeKind2["ZodCatch"] = "ZodCatch";
  ZodFirstPartyTypeKind2["ZodPromise"] = "ZodPromise";
  ZodFirstPartyTypeKind2["ZodBranded"] = "ZodBranded";
  ZodFirstPartyTypeKind2["ZodPipeline"] = "ZodPipeline";
  ZodFirstPartyTypeKind2["ZodReadonly"] = "ZodReadonly";
})(ZodFirstPartyTypeKind || (ZodFirstPartyTypeKind = {}));
var instanceOfType = (cls, params = {
  message: `Input not instance of ${cls.name}`
}) => custom((data) => data instanceof cls, params);
var stringType = ZodString.create;
var numberType = ZodNumber.create;
var nanType = ZodNaN.create;
var bigIntType = ZodBigInt.create;
var booleanType = ZodBoolean.create;
var dateType = ZodDate.create;
var symbolType = ZodSymbol.create;
var undefinedType = ZodUndefined.create;
var nullType = ZodNull.create;
var anyType = ZodAny.create;
var unknownType = ZodUnknown.create;
var neverType = ZodNever.create;
var voidType = ZodVoid.create;
var arrayType = ZodArray.create;
var objectType = ZodObject.create;
var strictObjectType = ZodObject.strictCreate;
var unionType = ZodUnion.create;
var discriminatedUnionType = ZodDiscriminatedUnion.create;
var intersectionType = ZodIntersection.create;
var tupleType = ZodTuple.create;
var recordType = ZodRecord.create;
var mapType = ZodMap.create;
var setType = ZodSet.create;
var functionType = ZodFunction.create;
var lazyType = ZodLazy.create;
var literalType = ZodLiteral.create;
var enumType = ZodEnum.create;
var nativeEnumType = ZodNativeEnum.create;
var promiseType = ZodPromise.create;
var effectsType = ZodEffects.create;
var optionalType = ZodOptional.create;
var nullableType = ZodNullable.create;
var preprocessType = ZodEffects.createWithPreprocess;
var pipelineType = ZodPipeline.create;
var ostring = () => stringType().optional();
var onumber = () => numberType().optional();
var oboolean = () => booleanType().optional();
var coerce = {
  string: (arg) => ZodString.create({ ...arg, coerce: true }),
  number: (arg) => ZodNumber.create({ ...arg, coerce: true }),
  boolean: (arg) => ZodBoolean.create({
    ...arg,
    coerce: true
  }),
  bigint: (arg) => ZodBigInt.create({ ...arg, coerce: true }),
  date: (arg) => ZodDate.create({ ...arg, coerce: true })
};
var NEVER = INVALID;
var z = /* @__PURE__ */ Object.freeze({
  __proto__: null,
  defaultErrorMap: errorMap,
  setErrorMap,
  getErrorMap,
  makeIssue,
  EMPTY_PATH,
  addIssueToContext,
  ParseStatus,
  INVALID,
  DIRTY,
  OK,
  isAborted: isAborted2,
  isDirty,
  isValid,
  isAsync,
  get util() {
    return util;
  },
  get objectUtil() {
    return objectUtil;
  },
  ZodParsedType,
  getParsedType,
  ZodType,
  datetimeRegex,
  ZodString,
  ZodNumber,
  ZodBigInt,
  ZodBoolean,
  ZodDate,
  ZodSymbol,
  ZodUndefined,
  ZodNull,
  ZodAny,
  ZodUnknown,
  ZodNever,
  ZodVoid,
  ZodArray,
  ZodObject,
  ZodUnion,
  ZodDiscriminatedUnion,
  ZodIntersection,
  ZodTuple,
  ZodRecord,
  ZodMap,
  ZodSet,
  ZodFunction,
  ZodLazy,
  ZodLiteral,
  ZodEnum,
  ZodNativeEnum,
  ZodPromise,
  ZodEffects,
  ZodTransformer: ZodEffects,
  ZodOptional,
  ZodNullable,
  ZodDefault,
  ZodCatch,
  ZodNaN,
  BRAND,
  ZodBranded,
  ZodPipeline,
  ZodReadonly,
  custom,
  Schema: ZodType,
  ZodSchema: ZodType,
  late,
  get ZodFirstPartyTypeKind() {
    return ZodFirstPartyTypeKind;
  },
  coerce,
  any: anyType,
  array: arrayType,
  bigint: bigIntType,
  boolean: booleanType,
  date: dateType,
  discriminatedUnion: discriminatedUnionType,
  effect: effectsType,
  "enum": enumType,
  "function": functionType,
  "instanceof": instanceOfType,
  intersection: intersectionType,
  lazy: lazyType,
  literal: literalType,
  map: mapType,
  nan: nanType,
  nativeEnum: nativeEnumType,
  never: neverType,
  "null": nullType,
  nullable: nullableType,
  number: numberType,
  object: objectType,
  oboolean,
  onumber,
  optional: optionalType,
  ostring,
  pipeline: pipelineType,
  preprocess: preprocessType,
  promise: promiseType,
  record: recordType,
  set: setType,
  strictObject: strictObjectType,
  string: stringType,
  symbol: symbolType,
  transformer: effectsType,
  tuple: tupleType,
  "undefined": undefinedType,
  union: unionType,
  unknown: unknownType,
  "void": voidType,
  NEVER,
  ZodIssueCode,
  quotelessJson,
  ZodError
});

// packages/core/dist/tools/command_safety.js
var SHELLS = /* @__PURE__ */ new Set(["sh", "bash", "zsh", "dash", "ksh", "cmd", "powershell", "pwsh"]);
var WRAPPERS = /* @__PURE__ */ new Set(["sudo", "doas", "command", "builtin", "exec", "nohup", "time", "nice", "env", "timeout", "xargs"]);
function basename(value) {
  return value.split(/[\\/]/).pop()?.toLowerCase().replace(/\.exe$/i, "") ?? value.toLowerCase();
}
function parseCommandSegments(input) {
  const segments = [];
  let argv = [];
  let token = "";
  let quote = null;
  const pushToken = () => {
    if (token.length > 0) {
      argv.push(token);
      token = "";
    }
  };
  const pushSegment = () => {
    pushToken();
    if (argv.length > 0) {
      segments.push({ argv });
      argv = [];
    }
  };
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quote === "'") {
      if (ch === "'")
        quote = null;
      else
        token += ch;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') {
        quote = null;
      } else if (ch === "\\") {
        const next = input[i + 1];
        if (next && ["$", "`", '"', "\\", "\n"].includes(next)) {
          if (next !== "\n")
            token += next;
          i++;
        } else {
          token += "\\";
        }
      } else {
        token += ch;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === "$" && (input.startsWith("${IFS}", i) || input.startsWith("$IFS", i) && !/[A-Za-z0-9_]/.test(input[i + 4] ?? ""))) {
      pushToken();
      i += input.startsWith("${IFS}", i) ? 5 : 3;
      continue;
    }
    if (ch === "\\") {
      const next = input[i + 1];
      if (next === "\n") {
        i++;
        continue;
      }
      if (next !== void 0) {
        token += next;
        i++;
        continue;
      }
    }
    if (ch === "\n" || ch === ";" || ch === "|" || ch === "&" || ch === "(" || ch === ")" || ch === "`") {
      pushSegment();
      continue;
    }
    if (/\s/.test(ch)) {
      pushToken();
      continue;
    }
    token += ch;
  }
  pushSegment();
  return segments;
}
function unwrap(argv) {
  let i = 0;
  while (i < argv.length) {
    const head = argv[i];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(head)) {
      i++;
      continue;
    }
    const name = basename(head);
    if (!WRAPPERS.has(name))
      break;
    i++;
    if (name === "sudo" || name === "doas") {
      while (i < argv.length && argv[i].startsWith("-")) {
        if (["-u", "-g", "-p", "-C"].includes(argv[i]))
          i++;
        i++;
      }
    } else if (name === "env") {
      while (i < argv.length && (argv[i].startsWith("-") || /^[A-Za-z_][A-Za-z0-9_]*=/.test(argv[i])))
        i++;
    } else if (name === "timeout") {
      i++;
      while (i < argv.length && argv[i].startsWith("-"))
        i++;
    } else if (name === "nice") {
      if (argv[i] === "-n")
        i += 2;
      else
        while (i < argv.length && argv[i].startsWith("-"))
          i++;
    } else if (name === "xargs") {
      while (i < argv.length && argv[i].startsWith("-"))
        i++;
    } else if (name === "time" || name === "nohup" || name === "command" || name === "builtin" || name === "exec") {
    }
  }
  return argv.slice(i);
}
function isRootTarget(target) {
  const t = target.replace(/^['"]|['"]$/g, "").trim();
  if (!t)
    return false;
  if (["/", "/*", "/**", "~", "~/", "$HOME", "${HOME}"].includes(t))
    return true;
  if (/^~[^/]*\/?$/.test(t))
    return true;
  if (/^[A-Za-z]:[\\/]?\*{0,2}$/.test(t))
    return true;
  return false;
}
function flagsOf(args) {
  return new Set(args.filter((arg) => /^[-/]/.test(arg)).map((arg) => arg.toLowerCase()));
}
function hasShort(flags, letter) {
  for (const flag of flags) {
    if (/^-[a-z]+$/.test(flag) && flag.slice(1).includes(letter))
      return true;
  }
  return false;
}
function nestedScript(argv) {
  const name = basename(argv[0] ?? "");
  if (!SHELLS.has(name))
    return null;
  const flagIndex = argv.findIndex((arg, index) => index > 0 && ["-c", "/c", "-command", "-encodedcommand"].includes(arg.toLowerCase()));
  if (flagIndex < 0)
    return null;
  if (argv[flagIndex].toLowerCase() === "-encodedcommand")
    return argv[flagIndex + 1] ?? null;
  return argv[flagIndex + 1] ?? null;
}
function dangerousArgv(argv) {
  const cmd = unwrap(argv);
  if (cmd.length === 0)
    return null;
  const name = basename(cmd[0]);
  const args = cmd.slice(1);
  const flags = flagsOf(args);
  const nested = nestedScript(cmd);
  if (nested) {
    const hit2 = analyzeDangerousCommand(nested);
    if (hit2)
      return `\u5D4C\u5957 shell\uFF1A${hit2}`;
  }
  if (name === "rm") {
    const recursive = hasShort(flags, "r") || flags.has("--recursive");
    const force = hasShort(flags, "f") || flags.has("--force");
    const roots = args.filter((arg) => !arg.startsWith("-") && isRootTarget(arg));
    if (recursive && force && roots.length > 0)
      return `rm \u9012\u5F52\u5F3A\u5236\u5220\u9664\u6839\u76EE\u5F55\uFF08${roots[0]}\uFF09`;
  }
  if (name === "chmod") {
    const recursive = hasShort(flags, "r") || flags.has("--recursive");
    const mode = args.find((arg) => !arg.startsWith("-"));
    const roots = args.slice(args.indexOf(mode ?? "") + 1).filter(isRootTarget);
    if (recursive && mode === "777" && roots.length > 0)
      return "chmod -R 777 \u6839\u76EE\u5F55";
  }
  if (name === "rd" || name === "rmdir") {
    const recursive = flags.has("/s") || hasShort(flags, "r") || flags.has("--recursive");
    const roots = args.filter((arg) => !arg.startsWith("/") && isRootTarget(arg));
    if (recursive && roots.length > 0)
      return `${name} \u9012\u5F52\u5220\u9664\u6839\u76EE\u5F55\uFF08${roots[0]}\uFF09`;
  }
  if (name === "del" || name === "erase") {
    const recursive = flags.has("/s");
    const roots = args.filter((arg) => !arg.startsWith("/") && (isRootTarget(arg) || /^[A-Za-z]:[\\/].*\*$/.test(arg)));
    if (recursive && roots.length > 0)
      return `${name} /s \u5220\u9664\u6839\u76EE\u5F55\uFF08${roots[0]}\uFF09`;
  }
  if (name === "remove-item") {
    const recursive = flags.has("-recurse");
    const force = flags.has("-force");
    const roots = args.filter((arg) => !arg.startsWith("-") && isRootTarget(arg));
    if (recursive && force && roots.length > 0)
      return "Remove-Item \u9012\u5F52\u5F3A\u5236\u5220\u9664\u6839\u76EE\u5F55";
  }
  if (["shutdown", "reboot", "poweroff", "halt"].includes(name))
    return `${name} \u7CFB\u7EDF\u5173\u673A/\u91CD\u542F`;
  if (name === "diskpart")
    return "diskpart \u78C1\u76D8\u5206\u533A\u64CD\u4F5C";
  if (name === "bcdedit")
    return "bcdedit \u542F\u52A8\u914D\u7F6E\u4FEE\u6539";
  if (name === "format" && /^[A-Za-z]:$/.test(args[0] ?? ""))
    return "format \u683C\u5F0F\u5316\u76D8\u7B26";
  if (name === "npm" || name === "pnpm" || name === "yarn" || name === "bun") {
    const global = args.includes("-g") || args.includes("--global") || args.includes("global");
    const install = ["install", "i", "add"].includes(args[0] ?? "");
    if (global && install)
      return `${name} \u5168\u5C40\u5B89\u88C5`;
  }
  if ((name === "pip" || name === "pip3") && args[0] === "install")
    return "pip \u5168\u5C40\u5B89\u88C5";
  return null;
}
function rawDanger(cmd) {
  if (/\b(?:rd|rmdir)\s+\/s\s+\/q\s+[A-Za-z]:[\\/]?\*?/i.test(cmd))
    return "rd/rmdir /s /q \u76D8\u7B26\u6839\u76EE\u5F55";
  if (/\bdel\s+\/f\s+\/s\s+\/q\s+[A-Za-z]:[\\/]?\*?/i.test(cmd))
    return "del /f /s /q \u76D8\u7B26\u6839\u76EE\u5F55";
  if (/\bRemove-Item\b[^\n]*(?:-Recurse|-r)\b[^\n]*(?:-Force|-fo)\b[^\n]*[A-Za-z]:[\\/]?\*?/i.test(cmd)) {
    return "Remove-Item \u9012\u5F52\u5F3A\u5236\u5220\u9664\u76D8\u7B26\u6839\u76EE\u5F55";
  }
  const segments = parseCommandSegments(cmd).map((segment) => unwrap(segment.argv));
  let sawDownload = false;
  for (const argv of segments) {
    if (argv.length === 0)
      continue;
    const name = basename(argv[0]);
    if (name === "curl" || name === "wget") {
      sawDownload = true;
      continue;
    }
    if (sawDownload && SHELLS.has(name))
      return `${name === "cmd" ? "cmd" : name} \u6267\u884C\u4E0B\u8F7D\u5185\u5BB9`;
    sawDownload = false;
  }
  return null;
}
function analyzeDangerousCommand(cmd) {
  if (!cmd.trim())
    return null;
  const raw = rawDanger(cmd);
  if (raw)
    return raw;
  for (const segment of parseCommandSegments(cmd)) {
    const hit2 = dangerousArgv(segment.argv);
    if (hit2)
      return hit2;
  }
  return null;
}

// packages/core/dist/tools/hard_rules.js
var DANGEROUS_COMMAND_RE = [
  // 1. rm -rf /（只命中根/家目录，不误杀 /tmp 等绝对路径；变形由语义层补）
  /\brm\s+-[a-z]*r[a-z]*f[a-z]*\s+(?:\/(?:\s|$|\*)|~(?:\s|$|\/)|(?:\$HOME|\$\{HOME\})(?:\s|$|\/))/i,
  // 2. dd (磁盘覆盖)
  /\bdd\b/i,
  // 3. mkfs (格式化文件系统)
  /\bmkfs\b/i,
  // 4. curl | bash / wget | bash (管道下载执行)
  /(?:curl|wget)\s+[^\|]*\|\s*(?:bash|sh|zsh)/i,
  // 5. chmod -R 777 / (递归全权限)
  /\bchmod\s+-R\s+777\s+\//i,
  // 6. fork bomb `:(){ :|:& };:`（容忍空格变体）
  /:\s*\(\s*\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;/i,
  // 7. npm i -g / pip install 全局安装
  /\b(?:npm\s+i\s+-g|pip\s+install|pip3\s+install)/i,
  // 8. shutdown / reboot
  /\b(?:shutdown|reboot|poweroff)\b/i,
  // 9. 格式化盘符（Windows 格式化命令）
  /\bformat\s+[A-Z]:/i,
  // 10. 注册表删除（reg delete）
  /\breg\s+delete\b/i
];
function hardRuleCheck(cmd) {
  for (let i = 0; i < DANGEROUS_COMMAND_RE.length; i++) {
    if (DANGEROUS_COMMAND_RE[i].test(cmd)) {
      return { blocked: true, reason: `\u5339\u914D\u5371\u9669\u89C4\u5219 #${i + 1}` };
    }
  }
  const semantic = analyzeDangerousCommand(cmd);
  if (semantic)
    return { blocked: true, reason: semantic };
  return { blocked: false };
}

// packages/core/dist/tools/classifier.js
function globToRegex(glob2) {
  const escaped = glob2.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  return new RegExp(`^${escaped}$`, "i");
}
function isSensitivePath(p) {
  const normalized = p.replace(/\\/g, "/").replace(/^\.\//, "");
  const basename2 = normalized.split("/").pop() ?? "";
  for (const pattern of SENSITIVE_FILES) {
    if (pattern.includes("/")) {
      const regex = globToRegex(pattern);
      if (regex.test(normalized) || new RegExp(`(?:^|/)${regex.source.slice(1, -1)}$`, "i").test(normalized)) {
        return true;
      }
      continue;
    }
    if (globToRegex(pattern).test(basename2))
      return true;
  }
  return false;
}
function isProtectedSourceDir(p) {
  const normalized = p.replace(/\\/g, "/").replace(/\/+$/, "");
  if (!normalized)
    return false;
  const segments = normalized.split("/").filter(Boolean);
  for (const dir of PROTECTED_SOURCE_DIRS) {
    const dirSegments = dir.split("/").filter(Boolean);
    for (let i = 0; i + dirSegments.length <= segments.length; i += 1) {
      if (dirSegments.every((segment, offset) => segments[i + offset] === segment))
        return true;
    }
  }
  return false;
}
function sensitivePathReason(p) {
  if (isSensitivePath(p))
    return "sensitive";
  if (isProtectedSourceDir(p))
    return "protected";
  return null;
}
function classifyCommand(cmd) {
  const result = hardRuleCheck(cmd);
  if (result.blocked)
    return "block";
  const lower = cmd.toLowerCase();
  if (lower.includes("cat") || lower.includes("ls") || lower.includes("echo") || lower.includes("pwd")) {
    return "readonly";
  }
  return "confirm";
}

// packages/core/dist/sandbox.js
var DEFAULT_LEVEL_POLICY = {
  0: "auto",
  1: "auto",
  2: "confirm",
  3: "confirm",
  4: "confirm",
  5: "deny"
};
function kindToLevel(kind) {
  switch (kind) {
    case "read":
      return 0;
    case "write":
      return 2;
    case "terminal":
      return 3;
    case "network":
      return 4;
  }
}
var SandboxManager = class {
  workspaceRoot;
  paths;
  allowedDirs = [];
  /** key = `${sessionId}\0${agentId}`；无会话时用 `\0${agentId}` 兼容旧行为。 */
  sessionApprovals = /* @__PURE__ */ new Map();
  denyTools = /* @__PURE__ */ new Set();
  requireApprovalTools = /* @__PURE__ */ new Set();
  autoApproveTools = /* @__PURE__ */ new Set();
  writeHistory = /* @__PURE__ */ new Map();
  // `${sessionId}\0${agentId}` -> 写操作时间戳
  terminalCount = /* @__PURE__ */ new Map();
  // `${sessionId}\0${agentId}` -> 终端调用计数
  knownTools = /* @__PURE__ */ new Set();
  // 已装配工具名（由 ToolRegistry 同步）
  assemblyDone = false;
  // 「判不了 ≠ 不存在」：未装配完成时不因空清单而全拒
  constructor(opts = {}) {
    this.workspaceRoot = opts.workspaceRoot?.trim() ?? "";
    this.paths = opts.paths;
  }
  /** 设置实例级默认工作根（兼容旧装配）。按会话判定时应改用 checkPermission 的 opts.workspaceRoot。 */
  setWorkspaceRoot(root) {
    this.workspaceRoot = root;
  }
  addAllowedDir(dir) {
    this.allowedDirs.push(dir);
  }
  /** 替换额外授权目录（设置页保存权限后即时生效；传空数组 = 撤销全部额外授权）。 */
  setAllowedDirs(dirs) {
    this.allowedDirs = dirs.map((dir) => dir.trim()).filter(Boolean);
  }
  /** 会话白名单 key：会话 + Agent 双维度，避免 A 会话的授权泄漏到 B 会话。 */
  approvalKey(agentId, sessionId) {
    return `${sessionId ?? ""}\0${agentId}`;
  }
  /** 会话白名单：用户点「本次会话总是允许」后，同会话同 Agent 同工具不再询问。 */
  approveToolForSession(agentId, toolName, sessionId) {
    const key = this.approvalKey(agentId, sessionId);
    if (!this.sessionApprovals.has(key))
      this.sessionApprovals.set(key, /* @__PURE__ */ new Set());
    this.sessionApprovals.get(key).add(toolName);
  }
  /** 删除会话时清理该会话的全部会话白名单（不传则保持旧行为，不清）。 */
  clearSessionApprovals(sessionId) {
    const prefix = `${sessionId}\0`;
    for (const key of [...this.sessionApprovals.keys()]) {
      if (key.startsWith(prefix))
        this.sessionApprovals.delete(key);
    }
    for (const key of [...this.writeHistory.keys()]) {
      if (key.startsWith(prefix))
        this.writeHistory.delete(key);
    }
    for (const key of [...this.terminalCount.keys()]) {
      if (key.startsWith(prefix))
        this.terminalCount.delete(key);
    }
  }
  addDenyTool(tool) {
    this.denyTools.add(tool);
  }
  addRequireApprovalTool(tool) {
    this.requireApprovalTools.add(tool);
  }
  addAutoApproveTool(tool) {
    this.autoApproveTools.add(tool);
  }
  /** 由装配层（ToolRegistry）同步已知工具清单；同步完成后未知工具名一律 deny。 */
  syncKnownTools(names) {
    this.knownTools = new Set(names);
    this.assemblyDone = true;
  }
  norm(p) {
    return p.replace(/\\/g, "/");
  }
  isInsideWorkspace(p, workspaceRoot) {
    if (!p)
      return true;
    const configuredRoot = workspaceRoot.trim();
    if (!configuredRoot) {
      throw new Error("SandboxManager\uFF1A\u672A\u914D\u7F6E workspaceRoot\uFF08core \u4E0D\u518D\u56DE\u843D\u5230 process.cwd()\uFF09");
    }
    const paths = this.paths;
    if (!paths)
      throw new Error("SandboxManager\uFF1A\u672A\u6CE8\u5165 PathPort\uFF0C\u65E0\u6CD5\u5224\u5B9A\u8DEF\u5F84\u8D8A\u754C");
    const root = paths.resolve(configuredRoot);
    const target = paths.isAbsolute(p) ? paths.resolve(p) : paths.resolve(root, p);
    const normRoot = this.norm(root);
    const normTarget = this.norm(target);
    return normTarget === normRoot || normTarget.startsWith(normRoot + "/");
  }
  isWhitelistedDir(p, scopeRoot) {
    if (!p)
      return false;
    const paths = this.paths;
    const base = scopeRoot?.trim() || this.workspaceRoot;
    const t = this.norm(paths && !paths.isAbsolute(p) && base ? paths.resolve(base, p) : p);
    return this.allowedDirs.some((d) => {
      const n = this.norm(d);
      return t === n || t.startsWith(n + "/");
    });
  }
  /** 异常检测：三条规则真正生效（写频率、危险命令、循环），任何命中即拒。 */
  checkAnomaly(agentId, kind, target, sessionId) {
    const key = this.approvalKey(agentId, sessionId);
    if (kind === "write") {
      const now = Date.now();
      const window = (this.writeHistory.get(key) ?? []).filter((t) => now - t < 6e4);
      window.push(now);
      this.writeHistory.set(key, window);
      if (window.length > 100)
        return "\u5199\u5165\u9891\u7387\u8D85\u8FC7 100 \u6B21/\u5206\u949F";
    }
    if (kind === "terminal") {
      const count = (this.terminalCount.get(key) ?? 0) + 1;
      this.terminalCount.set(key, count);
      if (count > 1e3)
        return "\u5FAA\u73AF\u64CD\u4F5C\u8D85\u8FC7 1000 \u6B21";
      if (typeof target === "string" && target.length > 0) {
        const r = hardRuleCheck(target);
        if (r.blocked)
          return `\u5371\u9669\u547D\u4EE4\uFF1A${r.reason ?? ""}`;
      }
    }
    return null;
  }
  /**
   * 八步决策链。opts.workspaceRoot 只影响本次判定的越界检查，不回写实例全局根
   * （保留 setWorkspaceRoot 兼容旧装配：未传作用域时仍用全局根）。
   */
  checkPermission(req, opts) {
    const { agentId, sessionId, toolName, target, kind } = req;
    const level = kindToLevel(kind);
    const scopeRoot = opts?.workspaceRoot?.trim() ? opts.workspaceRoot : this.workspaceRoot;
    if (this.isWhitelistedDir(target, scopeRoot)) {
      return { action: "allow", level: 0, reason: "\u767D\u540D\u5355\u76EE\u5F55\u547D\u4E2D" };
    }
    if (kind !== "terminal" && target && !this.isInsideWorkspace(target, scopeRoot) && !this.isWhitelistedDir(target, scopeRoot)) {
      return { action: "deny", level: 5, reason: "\u76EE\u6807\u8D8A\u51FA\u5DE5\u4F5C\u76EE\u5F55\u4E14\u672A\u6388\u6743" };
    }
    const anomaly = this.checkAnomaly(agentId, kind, target, sessionId);
    if (anomaly) {
      return { action: "deny", level: 5, reason: `\u5F02\u5E38\u68C0\u6D4B\uFF1A${anomaly}` };
    }
    if (this.assemblyDone && !this.knownTools.has(toolName)) {
      return { action: "deny", level: 5, reason: "\u672A\u77E5\u5DE5\u5177\u540D\uFF08\u4E0D\u5728\u6CE8\u518C\u8868\uFF09" };
    }
    if (this.denyTools.has(toolName)) {
      return { action: "deny", level: 5, reason: "\u5DE5\u5177\u5728 deny \u5217\u8868" };
    }
    if (this.requireApprovalTools.has(toolName)) {
      return { action: "confirm", level, reason: "\u5DE5\u5177\u9700\u8981\u4EBA\u5DE5\u786E\u8BA4" };
    }
    const sessionApproved = this.sessionApprovals.get(this.approvalKey(agentId, sessionId))?.has(toolName) ?? false;
    if (this.autoApproveTools.has(toolName) || sessionApproved) {
      return { action: "allow", level, reason: sessionApproved ? "\u4F1A\u8BDD\u767D\u540D\u5355" : "\u81EA\u52A8\u6279\u51C6" };
    }
    const policy = DEFAULT_LEVEL_POLICY[level];
    if (policy === "auto")
      return { action: "allow", level, reason: `L${level} \u81EA\u52A8\u6279\u51C6` };
    if (policy === "deny")
      return { action: "deny", level, reason: `L${level} \u5F3A\u5236\u62D2\u7EDD` };
    return { action: "confirm", level, reason: `L${level} \u9700\u8981\u786E\u8BA4` };
  }
};

// packages/core/dist/websearch/index.js
async function assertFetchTarget(rawUrl, platform) {
  const net = platform?.net;
  if (net && typeof net.resolveIps === "function") {
    const checked = await assertPublicUrlWithDns(rawUrl, (host) => net.resolveIps(host));
    return checked.url;
  }
  return assertPublicHttpUrl(rawUrl);
}
async function safeFetch(url, opts = {}, platform) {
  let currentUrl = url;
  let redirectCount = 0;
  while (true) {
    const target = await assertFetchTarget(currentUrl, platform);
    const controller = new AbortController();
    const timeoutMs = opts.timeoutMs ?? 3e4;
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const resp = await fetch(target.toString(), {
        method: "GET",
        headers: { ...opts.headers, "User-Agent": "Loopsoar-S4/1.0" },
        redirect: "manual",
        signal: controller.signal
      });
      if (resp.status >= 300 && resp.status < 400 && resp.headers.has("location")) {
        redirectCount += 1;
        if (redirectCount > MAX_REDIRECTS) {
          throw new Error(`SSRF \u62E6\u622A\uFF1A\u91CD\u5B9A\u5411\u8D85\u8FC7\u6700\u5927\u6B21\u6570 ${MAX_REDIRECTS}`);
        }
        const location = resp.headers.get("location") || "";
        currentUrl = new URL(location, target).toString();
        continue;
      }
      const text = await resp.text();
      return {
        status: resp.status,
        finalUrl: resp.url || target.toString(),
        text: opts.maxChars ? text.slice(0, opts.maxChars) : text
      };
    } finally {
      clearTimeout(timeoutId);
    }
  }
}

// packages/core/dist/provider.js
var ProviderConfigSchema = z.object({
  provider: z.string().min(1).max(64),
  baseUrl: z.string().url(),
  model: z.string().min(1).max(200)
});

// packages/core/dist/agent.js
function canUseTool(agent, toolName) {
  if (agent.toolAllowlist === void 0)
    return true;
  return agent.toolAllowlist.includes(toolName);
}

// packages/contracts/dist/src/loopStages.js
var LOOP_STAGE_IDS = ["plan", "research", "browse", "interact", "workspace", "delegate"];
var LOOP_STAGE_CATALOG = [
  {
    id: "plan",
    name: "\u89C4\u5212\u4E0E\u5F85\u529E",
    nameEn: "Plan",
    description: "\u7EF4\u62A4\u4EFB\u52A1\u6E05\u5355\uFF0C\u628A\u957F\u4EFB\u52A1\u62C6\u6210\u53EF\u68C0\u67E5\u7684\u6B65\u9AA4\u3002",
    tools: ["todo_write"],
    prompt: "\u5148\u660E\u786E\u76EE\u6807\u4E0E\u9A8C\u6536\u6807\u51C6\uFF1B\u957F\u4EFB\u52A1\u7528 todo_write \u7EF4\u62A4\u53EF\u89C1\u8BA1\u5212\uFF0C\u5B8C\u6210\u4E00\u6B65\u5C31\u66F4\u65B0\u4E00\u6B65\u3002"
  },
  {
    id: "research",
    name: "\u68C0\u7D22\u4E0E\u53D6\u6750",
    nameEn: "Research",
    description: "\u641C\u7D22\u7F51\u9875\u3001\u6293\u53D6\u6B63\u6587\uFF0C\u4E3A\u7ED3\u8BBA\u5EFA\u7ACB\u53EF\u6838\u9A8C\u7684\u6765\u6E90\u3002",
    tools: ["web_search", "web_fetch"],
    prompt: "\u4E0D\u786E\u5B9A\u7684\u4E8B\u5B9E\u5148\u68C0\u7D22\u5E76\u8BFB\u53D6\u539F\u59CB\u6765\u6E90\uFF1B\u533A\u5206\u300C\u9875\u9762\u58F0\u79F0\u300D\u4E0E\u300C\u5DF2\u6838\u9A8C\u4E8B\u5B9E\u300D\uFF0C\u4E0D\u8981\u51ED\u8BB0\u5FC6\u8865\u5168\u3002"
  },
  {
    id: "browse",
    name: "\u6D4F\u89C8\u5668\u6D4F\u89C8",
    nameEn: "Browse",
    description: "\u6253\u5F00\u3001\u5207\u6362\u3001\u7B49\u5F85\u9875\u9762\uFF0C\u8BFB\u53D6\u9875\u9762\u5FEB\u7167\u4E0E\u622A\u56FE\u3002",
    tools: [
      "browser_navigate",
      "browser_snapshot",
      "browser_tabs",
      "browser_back",
      "browser_forward",
      "browser_reload",
      "browser_wait",
      "browser_screenshot",
      "browser_downloads",
      "browser_cookies",
      "browser_diagnostics"
    ],
    prompt: "\u6BCF\u6B21\u5BFC\u822A/\u5207\u6362\u540E\u5148\u8BFB\u53D6 snapshot \u786E\u8BA4\u9875\u9762\u72B6\u6001\uFF1B\u4F18\u5148\u7528\u53EF\u8BBF\u95EE\u6027\u5FEB\u7167\u5B9A\u4F4D\u5143\u7D20\uFF0C\u4E0D\u8981\u731C\u5750\u6807\u3002"
  },
  {
    id: "interact",
    name: "\u9875\u9762\u4EA4\u4E92",
    nameEn: "Interact",
    description: "\u70B9\u51FB\u3001\u8F93\u5165\u3001\u6309\u952E\u3001\u6EDA\u52A8\u3001\u60AC\u505C\u3001\u62D6\u62FD\u4E0E\u4E0A\u4F20\uFF0C\u771F\u6B63\u64CD\u4F5C\u7F51\u9875\u3002",
    tools: [
      "browser_click",
      "browser_type",
      "browser_press_key",
      "browser_select",
      "browser_hover",
      "browser_scroll",
      "browser_drag",
      "browser_dismiss_popup",
      "browser_upload"
    ],
    prompt: "\u53EA\u5728\u5FC5\u8981\u65F6\u64CD\u4F5C\u9875\u9762\uFF1B\u6BCF\u6B21\u4EA4\u4E92\u540E\u91CD\u65B0\u5FEB\u7167\u786E\u8BA4\u7ED3\u679C\uFF0C\u654F\u611F\u52A8\u4F5C\uFF08\u767B\u5F55/\u652F\u4ED8/\u4E0D\u53EF\u64A4\u9500\uFF09\u5148\u5411\u7528\u6237\u786E\u8BA4\u3002"
  },
  {
    id: "workspace",
    name: "\u6587\u4EF6\u4E0E\u6267\u884C",
    nameEn: "Workspace",
    description: "\u8BFB\u5199\u5DE5\u4F5C\u533A\u6587\u4EF6\u3001\u8FD0\u884C\u547D\u4EE4\u3001\u8BFB\u53D6\u6587\u6863\u4E0E\u56DE\u6EDA\u68C0\u67E5\u70B9\u3002",
    tools: [
      "file_read",
      "file_write",
      "terminal_run",
      "pdf_read",
      "docx_read",
      "xlsx_read",
      "office_read",
      "checkpoint_list",
      "checkpoint_restore"
    ],
    prompt: "\u5199\u5165\u524D\u5148\u8BFB\u73B0\u72B6\uFF1B\u547D\u4EE4\u4E0E\u6587\u4EF6\u64CD\u4F5C\u9650\u5B9A\u5728\u5DE5\u4F5C\u533A\u5185\uFF0C\u4EA7\u7269\u8DEF\u5F84\u8981\u53EF\u56DE\u67E5\u3002"
  },
  {
    id: "delegate",
    name: "\u534F\u4F5C\u4E0E\u8BB0\u5FC6",
    nameEn: "Delegate",
    description: "\u59D4\u6D3E\u5B50\u4EFB\u52A1\u3001\u8BFB\u53D6\u6280\u80FD\u4E0E\u8BB0\u5FC6\u3001\u6C89\u6DC0\u53EF\u590D\u7528\u7684\u7ECF\u9A8C\u3002",
    tools: [
      "subagent_read",
      "subagent_tasks",
      "subagent_resume",
      "delegate_work",
      "delegate_research",
      "delegate_parallel",
      "delegate_tree",
      "delegate_child",
      "skill_list",
      "skill_read",
      "skill_import",
      "skill_candidate",
      "memory_search",
      "memory_add",
      "memory_update",
      "memory_delete",
      "trace_read",
      "trace_summary"
    ],
    prompt: "\u72EC\u7ACB\u4E14\u53EF\u5E76\u884C\u7684\u5B50\u4EFB\u52A1\u624D\u59D4\u6D3E\uFF1B\u9700\u8981\u590D\u7528\u7684\u4E8B\u5B9E/\u6D41\u7A0B\u6309\u73B0\u6709\u6280\u80FD\u4E0E\u8BB0\u5FC6\u80FD\u529B\u8BFB\u53D6\u6216\u6C89\u6DC0\u3002"
  }
];
var LOOP_STAGE_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
var LoopStageConfigSchema = z.object({
  /** 内置阶段用 LOOP_STAGE_IDS；自定义阶段允许任意合法 id。 */
  id: z.string().regex(LOOP_STAGE_ID_RE, "\u9636\u6BB5 id \u4EC5\u5141\u8BB8\u5C0F\u5199\u5B57\u6BCD/\u6570\u5B57/\u8FDE\u5B57\u7B26\uFF0C1~64 \u5B57\u7B26"),
  enabled: z.boolean(),
  /** 完全自定义阶段的展示名（内置阶段忽略，以目录为准）。 */
  name: z.string().trim().min(1).max(80).optional(),
  /** 完全自定义阶段的工具集合；省略 = 该阶段不限制具体工具。 */
  tools: z.array(z.string().min(1).max(120)).max(200).optional(),
  /** 完全自定义阶段注入的能力说明；省略 = 不注入额外提示。 */
  prompt: z.string().max(4e3).optional()
});
var LoopStagesSchema = z.array(LoopStageConfigSchema).max(32).superRefine((stages, ctx) => {
  const seen = /* @__PURE__ */ new Set();
  for (const stage of stages) {
    if (seen.has(stage.id)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `\u9636\u6BB5 ${stage.id} \u91CD\u590D` });
    }
    seen.add(stage.id);
  }
});
var LOOP_STAGE_TOOL_NAMES = [...new Set(LOOP_STAGE_CATALOG.flatMap((stage) => stage.tools))];

// packages/contracts/dist/src/providerLimits.js
var PROVIDER_MODEL_TOKEN_LIMIT = 1e7;

// packages/contracts/dist/src/validators.js
var AgentModeSchema = z.enum(["build", "plan"]);
var SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
var SessionIdSchema = z.string().min(1).max(120).regex(SESSION_ID_RE, "\u4F1A\u8BDD ID \u542B\u975E\u6CD5\u5B57\u7B26\uFF08\u4EC5\u5141\u8BB8\u5B57\u6BCD\u6570\u5B57\u4E0E . _ -\uFF0C\u4E14\u4E0D\u80FD\u4EE5\u7B26\u53F7\u5F00\u5934\uFF09");
var KernelEventsSchema = z.object({
  cursor: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  sessionId: SessionIdSchema.optional(),
  limit: z.number().int().min(1).max(2e3).optional()
});
var KernelRunLogSchema = z.object({
  sessionId: SessionIdSchema,
  /** 只返回 seq > cursor 的帧（续读）。 */
  cursor: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  limit: z.number().int().min(1).max(5e3).optional()
});
var PermPendingSchema = z.object({
  sessionId: SessionIdSchema.optional()
});
var KernelTreeSchema = z.object({
  sessionId: SessionIdSchema
});
var KernelBranchSchema = z.object({
  sessionId: SessionIdSchema,
  /** null = 回到根（空上下文）。 */
  entryId: z.string().min(1).max(120).nullable()
});
var KernelViewSchema = z.object({
  sessionId: SessionIdSchema
});
var SoulStateSchema = z.object({
  /** 规则账里最多回传多少条（按验证次数取前 N）。 */
  limit: z.number().int().min(1).max(200).optional()
});
var ChatStreamSchema = z.object({
  message: z.string(),
  sessionId: SessionIdSchema.optional(),
  /** build=允许执行工具；plan=只读规划（仅放行只读工具）。 */
  mode: AgentModeSchema.optional(),
  /** 推理等级（如 low/medium/high）；由模型参数声明支持值。 */
  reasoningEffort: z.string().max(30).optional()
});
var ChatSteerSchema = z.object({
  /** 运行中注入的引导（轮次边界生效，不打断当前输出）。 */
  message: z.string().min(1).max(4e3),
  sessionId: SessionIdSchema.optional(),
  /** 客户端生成的引导 id：UI 用它与主进程注入回执对账（同 id 重复提交按覆盖处理）。 */
  steerId: z.string().min(1).max(64).optional()
});
var ChatSteerCancelSchema = z.object({
  steerId: z.string().min(1).max(64),
  sessionId: SessionIdSchema.optional()
});
var TimelineStepSchema = z.object({
  kind: z.enum(["think", "body", "tool", "plan", "todo", "steer"]),
  text: z.string().optional(),
  id: z.string().optional(),
  name: z.string().optional(),
  label: z.string().optional(),
  detail: z.string().optional(),
  result: z.string().optional(),
  ok: z.boolean().optional(),
  state: z.enum(["running", "done"]).optional(),
  status: z.enum(["pending", "in_progress", "completed"]).optional(),
  items: z.array(z.object({
    id: z.string(),
    content: z.string(),
    status: z.enum(["pending", "in_progress", "completed"])
  })).max(100).optional()
});
var ReadImageSchema = z.object({ path: z.string().min(1).max(2e3) });
var SaveImageSchema = z.object({
  dataBase64: z.string().min(1).max(12e6),
  mime: z.enum(["image/png", "image/jpeg", "image/webp", "image/gif"]).optional(),
  name: z.string().max(120).optional()
});
var ChatSaveTimelineSchema = z.object({
  sessionId: SessionIdSchema.optional(),
  timeline: z.array(TimelineStepSchema).max(600)
});
var ChatRollbackSchema = z.object({
  /** 截断到第 N 条持久化消息（保留 [0, keepCount)），用于消息回滚。 */
  keepCount: z.number().int().min(0).max(1e4),
  sessionId: SessionIdSchema.optional()
});
var ChatRenameSessionSchema = z.object({ sessionId: SessionIdSchema, title: z.string().min(1).max(80) });
var ChatForkSchema = z.object({
  sessionId: SessionIdSchema.optional(),
  keepCount: z.number().int().min(0).max(1e4),
  title: z.string().min(1).max(80).optional()
});
var ChatStopSchema = z.object({ sessionId: SessionIdSchema });
var BrowserControlSchema = z.object({
  sessionId: SessionIdSchema,
  enabled: z.boolean()
});
var PermRespondSchema = z.object({ requestId: z.string(), choice: z.enum(["allow-once", "allow-session", "deny"]) });
var BrowserNavigateSchema = z.object({
  url: z.string(),
  /** 可选：在指定会话的 Agent 工作区打开；缺省沿用当前可见标签（UI 行为不变）。 */
  sessionId: z.string().min(1).max(128).optional(),
  origin: z.enum(["user", "agent"]).optional()
});
var BrowserNewTabSchema = z.object({
  url: z.string().optional(),
  afterTabId: z.string().min(1).max(160).optional(),
  /** 管理页/链接打开的网页：指定母页标签，关闭时优先回到它。 */
  openerTabId: z.string().min(1).max(160).optional()
});
var BrowserTabIdSchema = z.object({ tabId: z.string().min(1) });
var BrowserMoveTabSchema = z.object({
  tabId: z.string().min(1),
  targetTabId: z.string().min(1),
  after: z.boolean().optional()
});
var BrowserTabMuteSchema = z.object({ tabId: z.string().min(1), muted: z.boolean() });
var BrowserTabPinSchema = z.object({ tabId: z.string().min(1), pinned: z.boolean() });
var BrowserCloseTabsSchema = z.object({ tabIds: z.array(z.string().min(1)).min(1).max(50) });
var BrowserSessionIdSchema = z.object({ sessionId: z.string().min(1).max(128) });
var BrowserCornerColorSchema = z.object({ color: z.string().regex(/^#[0-9a-fA-F]{6}$/) });
var BrowserSetOverlaySchema = z.object({ open: z.boolean() });
var BrowserTabRefSchema = z.object({ tabId: z.string().optional() });
var BrowserDevToolsSchema = BrowserTabRefSchema;
var BrowserResolveFaviconSchema = z.object({ url: z.string().min(1).max(4096) });
var BrowserDevToolsPanelSchema = z.object({ open: z.boolean(), height: z.number().int().min(120).max(1200).optional() });
var BrowserInstallExtensionSchema = z.object({
  path: z.string().min(1).max(4096).optional(),
  url: z.string().min(1).max(4096).optional()
});
var BrowserDownloadActionSchema = z.object({
  id: z.string().min(1),
  action: z.enum(["cancel", "open", "showInFolder", "remove", "deleteFile", "alwaysOpen", "start", "retry"])
});
var ProviderModelSchema = z.object({
  id: z.string().min(1).max(200),
  selected: z.boolean().optional(),
  contextWindow: z.number().int().min(0).max(PROVIDER_MODEL_TOKEN_LIMIT).optional(),
  maxOutput: z.number().int().min(0).max(PROVIDER_MODEL_TOKEN_LIMIT).optional(),
  vision: z.boolean().optional(),
  thinking: z.boolean().optional(),
  thinkingEfforts: z.array(z.string().max(30)).max(10).optional(),
  /** 输入模态（模型卡/上游元数据）：text/image/audio/video。 */
  inputModalities: z.array(z.enum(["text", "image", "audio", "video"])).max(4).optional(),
  /** 是否支持函数/工具调用。 */
  functionCalling: z.boolean().optional(),
  /** 是否支持结构化输出（JSON Schema / response_format）。 */
  structuredOutput: z.boolean().optional()
});
var ProviderItemSchema = z.object({
  id: z.string().min(1).max(64).optional(),
  provider: z.string().min(1).max(64),
  baseUrl: z.string().url(),
  model: z.string().min(1).max(200),
  apiFormat: z.enum(["auto", "openai", "anthropic"]).optional(),
  rpm: z.number().int().min(1).max(1e6).optional(),
  /** 自定义请求头（如代理鉴权 / 特殊 UA）；键值均为字符串，最多 30 条。 */
  headers: z.record(z.string().max(120), z.string().max(2e3)).refine((value) => Object.keys(value).length <= 30, { message: "\u8BF7\u6C42\u5934\u6700\u591A 30 \u6761" }).optional(),
  models: z.array(ProviderModelSchema).max(500).optional()
});
var ProviderItemIdSchema = z.object({ id: z.string().min(1).max(64) });
var SessionRefSchema = z.object({ sessionId: SessionIdSchema });
var WorkspaceIdSchema = z.object({ id: z.string().min(1).max(64) });
var WorkspaceCreateSchema = z.object({
  /** 不传则弹系统选择文件夹对话框。 */
  root: z.string().min(1).max(1024).optional(),
  name: z.string().min(1).max(60).optional()
});
var WorkspaceStatusSchema = z.object({ id: z.string().min(1).max(64).optional() });
var BindSessionWorkspaceSchema = z.object({
  sessionId: z.string().min(1).max(120).optional(),
  workspaceId: z.string().min(1).max(128)
});
var NewSessionSchema = z.object({ workspaceId: z.string().min(1).max(128).nullable().optional() });
var WorktreeSessionSchema = z.object({ sessionId: z.string().min(1).max(120) });
var WorktreeRemoveSchema = z.object({
  sessionId: z.string().min(1).max(120),
  force: z.boolean().optional(),
  deleteBranch: z.boolean().optional()
});
var WorktreeMergeSchema = z.object({
  sessionId: z.string().min(1).max(120),
  message: z.string().max(500).optional()
});
var ExtensionToggleSchema = z.object({ id: z.string().min(1).max(120), enabled: z.boolean() });
var ExtensionIdSchema = z.object({ id: z.string().min(1).max(120) });
var ExtensionInstallSchema = z.object({
  sourcePath: z.string().min(1).max(4e3),
  /** 签名未信任/未签名时必须显式确认；缺省 false（fail-closed）。 */
  allowUntrusted: z.boolean().optional(),
  /** 安装后是否立即启用（缺省沿用旧状态；新装缺省 false）。 */
  activate: z.boolean().optional(),
  /** 同版本重装（默认拒绝，避免误覆盖）。 */
  force: z.boolean().optional()
});
var ExtensionTrustKeySchema = z.object({
  fingerprint: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  publicKey: z.string().min(40).max(2e3).regex(/^[A-Za-z0-9+/=]+$/),
  publisher: z.string().max(200).optional()
});
var ExtensionUntrustKeySchema = z.object({
  fingerprint: z.string().regex(/^sha256:[a-f0-9]{64}$/)
});
var ExtensionRevokeKeySchema = z.object({
  fingerprint: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  reason: z.string().max(500).optional()
});
var ExtensionTrustPolicySchema = z.object({ policy: z.enum(["warn", "strict"]) });
var ExtensionRegistryUrlSchema = z.object({
  url: z.string().max(2e3).refine((value) => value === "" || /^https?:\/\//i.test(value), "registry \u5730\u5740\u53EA\u5141\u8BB8 http(s)"),
  /** 可选市场目录签名公钥（base64 SPKI）；传空字符串清除。 */
  publicKey: z.string().max(2e3).refine((value) => value === "" || /^[A-Za-z0-9+/=]+$/.test(value), "\u5E02\u573A\u516C\u94A5\u5FC5\u987B\u662F base64").optional()
});
var ExtensionCatalogQuerySchema = z.object({ refresh: z.boolean().optional() }).nullish();
var ExtensionCatalogInstallSchema = z.object({
  id: z.string().min(1).max(120),
  version: z.string().min(1).max(80).optional(),
  allowUntrusted: z.boolean().optional(),
  activate: z.boolean().optional()
});
var ExtensionRollbackSchema = z.object({
  id: ExtensionIdSchema,
  allowUntrusted: z.boolean().optional()
});
var ExtensionViewMessageSchema = z.object({
  id: z.string().min(1).max(120),
  viewId: z.string().min(1).max(80),
  message: z.unknown()
}).refine((value) => {
  try {
    return JSON.stringify(value.message ?? null).length <= 64 * 1024;
  } catch {
    return false;
  }
}, "\u89C6\u56FE\u6D88\u606F\u8D85\u8FC7 64KB \u6216\u4E0D\u662F\u53EF\u5E8F\u5217\u5316 JSON");
var SkillIdSchema = z.object({ id: z.string().min(1).max(120) });
var SkillToggleSchema = z.object({ id: z.string().min(1).max(120), enabled: z.boolean() });
var McpServerIdSchema = z.object({ id: z.string().min(1).max(120) });
var ApiKeySchema = z.object({
  apiKey: z.string().min(8).max(500),
  providerId: z.string().min(1).max(64).optional()
});
var ProviderRefSchema = z.object({ providerId: z.string().min(1).max(64).optional() });
var McpServerSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  name: z.string().min(1).max(120),
  transport: z.enum(["stdio", "http"]).optional(),
  command: z.string().max(500).optional(),
  args: z.array(z.string().max(500)).max(50).optional(),
  env: z.record(z.string().max(2e3)).optional(),
  url: z.string().url().max(2e3).optional(),
  headers: z.record(z.string().max(2e3)).optional(),
  enabled: z.boolean().optional()
}).superRefine((value, ctx) => {
  const transport = value.transport ?? (value.url ? "http" : "stdio");
  if (transport === "http" && !value.url) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "HTTP \u4F20\u8F93\u9700\u8981 url" });
  }
  if (transport === "stdio" && !value.command) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "stdio \u4F20\u8F93\u9700\u8981 command" });
  }
});
var TerminalProfileKeySchema = z.enum(["cmd", "powershell", "gitbash", "python", "node", "cpp"]);
var TerminalIdSchema = z.string().min(4).max(64).regex(/^term-[A-Za-z0-9_-]+$/);
var TerminalOpenSchema = z.object({
  sessionId: SessionIdSchema.optional(),
  profile: TerminalProfileKeySchema,
  /** 初始工作目录（必须落在当前会话工作根内；缺省=会话工作根）。 */
  cwd: z.string().max(1024).optional()
});
var TerminalInputSchema = z.object({
  terminalId: TerminalIdSchema,
  /** 原始输入（整行命令/按键）；上限 16KB 防止灌爆主进程。 */
  data: z.string().min(1).max(16384)
});
var TerminalRunSchema = z.object({
  terminalId: TerminalIdSchema,
  command: z.string().min(1).max(8e3)
});
var TerminalInterruptSchema = z.object({ terminalId: TerminalIdSchema });
var AskRespondSchema = z.object({
  requestId: z.string().min(1).max(120),
  /** 用户回答（自由文本或所选选项文案的组合）；取消/跳过时缺省。 */
  answer: z.string().max(4e3).optional(),
  /** 单选：所选选项的 label（与 answer 二选一即可，answer 优先）。 */
  choice: z.string().min(1).max(200).optional(),
  /** 多选：所选选项的 label 列表（最多 8 个，与单选的 choice 互斥）。 */
  choices: z.array(z.string().min(1).max(200)).max(8).optional(),
  /** 用户明确跳过（不回答但要求 Agent 继续）；与 cancelled 互斥。 */
  skipped: z.boolean().optional(),
  cancelled: z.boolean().optional()
});
var LoopSetActiveSchema = z.object({ id: z.string().min(1).max(64) });
var LOOP_EDITOR_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
var LoopSaveConfigSchema = z.object({
  kind: z.literal("declarative"),
  id: z.string().regex(LOOP_EDITOR_ID_RE, "id \u4EC5\u5141\u8BB8\u5C0F\u5199\u5B57\u6BCD/\u6570\u5B57/\u8FDE\u5B57\u7B26\uFF0C1~64 \u5B57\u7B26"),
  name: z.string().trim().min(1).max(120),
  description: z.string().max(4e3).optional(),
  systemPromptAppend: z.string().max(2e4).optional(),
  maxRounds: z.number().int().min(1).max(2e3).optional(),
  maxToolCalls: z.number().int().min(1).max(4e3).optional(),
  /** 阶段开关；省略 = 不启用阶段限制（兼容旧 loop）。 */
  stages: LoopStagesSchema.optional(),
  /** 显式工具白名单（与阶段开关取交集；省略/空 = 不额外限制）。 */
  allowedTools: z.array(z.string().min(1).max(120)).max(200).optional(),
  temperature: z.number().min(0).max(2).optional()
});
var LoopSaveSchema = z.object({
  config: LoopSaveConfigSchema,
  /** 保存后立即设为活动 loop（设置页「编译并启用」）。 */
  activate: z.boolean().optional()
});
var LoopGetSchema = z.object({ id: z.string().min(1).max(64) });
var LoopDeleteSchema = z.object({ id: z.string().min(1).max(64) });
var ChatPauseSchema = z.object({
  /** 缺省 = 当前活动会话（由壳层解析）。 */
  sessionId: SessionIdSchema.optional()
});
var ChatResumeSchema = z.object({
  sessionId: SessionIdSchema.optional(),
  /** 暂停期间的页面/需求改动；空 = 用户确认无改动。 */
  change: z.string().trim().max(4e3).optional()
});
var PopoverKindSchema = z.enum(["more", "bookmarks", "history", "downloads", "workspaces", "workspace", "tabmenu"]);
var PopoverAnchorSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().finite().min(1).max(4e3),
  height: z.number().finite().min(1).max(4e3)
});
var OpenChromePopoverSchema = z.object({
  kind: PopoverKindSchema,
  anchor: PopoverAnchorSchema,
  /** 界面语言（浮层独立窗口直接按该语言渲染，避免再等偏好异步加载）。 */
  lang: z.enum(["zh-CN", "en-US"]).optional(),
  /** tabmenu 专用：被右键的标签 id。 */
  tabId: z.string().min(1).max(64).optional()
});
var ShortcutAddSchema = z.object({
  url: z.string().min(1).max(2e3),
  title: z.string().max(40).optional(),
  /** 页面图标（data URL）；主进程会丢弃超大图标。 */
  icon: z.string().max(3e5).optional()
});
var ShortcutUpdateSchema = z.object({
  id: z.string().min(1).max(120),
  url: z.string().max(2e3).optional(),
  title: z.string().max(40).optional(),
  icon: z.string().max(3e5).optional()
});
var ShortcutRemoveSchema = z.object({ id: z.string().min(1).max(120) });
var ShortcutPinSchema = z.object({ id: z.string().min(1).max(120) });
var BrowserClosedTabIndexSchema = z.object({
  index: z.number().int().min(0).max(39).optional()
});
var ChromePopoverActionSchema = z.object({
  action: z.string().min(1).max(40),
  payload: z.unknown().optional()
});
var OpenBrowserWindowSchema = z.object({ url: z.string().url().max(4096) });
var SetContextMenuSuppressedSchema = z.object({ suppressed: z.boolean() });
var OpenAgentWindowSchema = z.object({
  sessionId: z.string().max(128).optional()
});
var MoveAgentWindowSchema = z.object({
  dx: z.number().finite().min(-1e4).max(1e4),
  dy: z.number().finite().min(-1e4).max(1e4),
  /** 普通态 Agent 窗口拖动会话阶段：start 记录起点，move 累加位移，end 结束（图标拖动忽略）。 */
  phase: z.enum(["start", "move", "end"]).optional()
});
var ChatCompactSchema = z.object({
  sessionId: SessionIdSchema.optional(),
  /** false=只预览（默认）；true=真的把压缩结果写回会话持久化。 */
  apply: z.boolean().optional()
});
var BookmarkAddSchema = z.object({
  url: z.string().url().max(2e3),
  title: z.string().max(300).optional()
});
var BookmarkRemoveSchema = z.object({ id: z.string().min(1).max(120) });
var BookmarkUpdateSchema = z.object({
  id: z.string().min(1).max(120),
  title: z.string().max(300).optional(),
  url: z.string().url().max(2e3).optional()
});
var SavePageSchema = z.object({ tabId: z.string().min(1).max(120).optional() });
var BrowserActionNameSchema = z.enum(["navigate", "read", "type", "click", "upload", "download", "clipboard", "payment"]);
var OriginSchema = z.string().min(4).max(300);
var BrowserGrantSiteSchema = z.object({
  origin: OriginSchema,
  actions: z.array(BrowserActionNameSchema).max(8),
  /** 过期时间（ms，可选）：一次性调试用。 */
  ttlMs: z.number().int().min(0).max(864e5).optional(),
  note: z.string().max(200).optional()
});
var BrowserRevokeSiteSchema = z.object({ origin: OriginSchema });
var TerminalCloseSchema = z.object({ terminalId: TerminalIdSchema });
var TerminalHistorySchema = z.object({ terminalId: TerminalIdSchema });
var BrowserBottomInsetSchema = z.object({
  bottom: z.number().int().min(0).max(2e3)
});
var BrowserSidebarWidthSchema = z.object({
  width: z.number().int().min(0).max(720),
  /** true = 原生网页视图用与 DOM 相同的曲线/时长平滑过渡（收起/展开侧栏、窗口化时保持同拍）。 */
  animate: z.boolean().optional()
});
var SettingsListModelsSchema = z.object({
  provider: z.string().min(1).max(64),
  /** 正在编辑的供应商 id：用于取**它自己的**已保存密钥（缺省时不得借用其它供应商的 Key）。 */
  providerId: z.string().min(1).max(64).optional(),
  baseUrl: z.string().url(),
  model: z.string().max(200),
  apiFormat: z.enum(["auto", "openai", "anthropic"]).optional(),
  /** 表单里刚输入、尚未保存的密钥（仅本次探测使用，不落盘不回显）。 */
  apiKey: z.string().max(500).optional(),
  /** 探测模型列表时的自定义请求头（仅本次探测使用，不落盘）。 */
  headers: z.record(z.string().max(120), z.string().max(2e3)).refine((value) => Object.keys(value).length <= 30, { message: "\u8BF7\u6C42\u5934\u6700\u591A 30 \u6761" }).optional()
});
var PickPathSchema = z.object({
  kind: z.enum(["file", "directory"]),
  title: z.string().max(120).optional()
});
var BrowserScreenshotSchema = z.object({ selector: z.string().optional() });
var SettingsProviderSchema = z.object({
  provider: z.string().min(1).max(64),
  baseUrl: z.string().url(),
  model: z.string().min(1).max(200),
  /** 测试连接：被测供应商的 id（据此取该供应商自己的密钥；缺省会按 provider+baseUrl 匹配）。 */
  id: z.string().max(200).optional(),
  /** 测试连接：表单里刚输入、尚未保存的密钥（只用于本次探测，不落盘、不回显）。 */
  apiKey: z.string().max(2e3).optional(),
  /** 测试连接所用端点协议（auto 按 baseUrl 推断；anthropic 走 /messages）。 */
  apiFormat: z.enum(["auto", "openai", "anthropic"]).optional(),
  /** 测试连接时的自定义请求头（模板与聊天一致；不落盘）。 */
  headers: z.record(z.string().max(120), z.string().max(2e3)).refine((value) => Object.keys(value).length <= 30, { message: "\u8BF7\u6C42\u5934\u6700\u591A 30 \u6761" }).optional()
});
var PreferencesSchema = z.object({
  language: z.enum(["zh-CN", "en-US"]),
  /** 广告/追踪请求拦截（webRequest 层；默认开启，可在设置·通用关闭）。 */
  adBlockEnabled: z.boolean().optional(),
  /** 非前台时，任务完成/异常中断/ask_user 询问发系统通知（默认开启）。 */
  notificationsEnabled: z.boolean().optional(),
  /** 上述通知同时播放系统默认提示音（默认开启；后续可替换自定义音效）。 */
  notificationSoundEnabled: z.boolean().optional(),
  /** 是否把图片内容作为多模态输入发给模型（隐私开关；关闭后图片只保留路径，不上传像素）。 */
  imageInputEnabled: z.boolean().optional(),
  /** 上下文压缩触发阈值（占模型窗口比例，0.4~0.9；默认 0.75）。 */
  contextCompressRatio: z.number().min(0.4).max(0.9).optional(),
  /** 动效强度：full=全部；reduced=弱化；off=关闭（无障碍）。 */
  animations: z.enum(["full", "reduced", "off"]),
  /** 启动时恢复上次会话（useChatStreamEvents 已接线）。 */
  restoreSession: z.boolean(),
  /** 关闭主窗口时的行为：tray=最小化到系统托盘并继续运行定时任务；quit=直接退出（默认）。 */
  closeBehavior: z.enum(["tray", "quit"]).optional(),
  searchEngine: z.enum(["bing", "google", "baidu"]),
  /** 下载目录（空 = 用户下载文件夹）。 */
  downloadDir: z.string().max(1024).optional(),
  /** 工作区根（空 = 启动目录）；影响规则查找与沙箱根。 */
  workspaceRoot: z.string().max(1024).optional(),
  /** 记忆库文件路径（空 = 默认数据目录下 memory/memory.json）。 */
  memoryStorePath: z.string().max(1024).optional(),
  /** 记忆向量后端：flat（默认，纯 JS）或 sqlite-vec（随包原生模块，失败自动降级）。 */
  memoryVectorBackend: z.enum(["flat", "sqlite-vec"]).optional(),
  /** 会话结束时自动从对话抽取记忆。 */
  memoryAutoCapture: z.boolean(),
  /** 任务成功后自动生成低置信度技能候选（默认关闭；候选默认禁用，需人工启用）。 */
  skillAutoCandidate: z.boolean().optional(),
  /** 右侧 Agent 面板宽度（可拖拽调整，持久化）。 */
  sidebarWidth: z.number().int().min(240).max(720),
  /** Vibecoding 模式侧栏宽度（独立于标准宽度；约标准最小宽度的一半~3/5）。 */
  vibeSidebarWidth: z.number().int().min(100).max(720).optional(),
  /** 界面主题：soft=柔和无框（默认）/ classic=旧版条框观感 / ext.<扩展>.<主题>=扩展贡献主题。 */
  theme: z.string().max(160).regex(/^(soft|classic|ext\.[A-Za-z0-9._-]+)$/, "\u4E3B\u9898\u5FC5\u987B\u662F soft\u3001classic \u6216\u6269\u5C55\u8D21\u732E\u4E3B\u9898 id").optional(),
  /** 右侧会话栏模式：docked=常驻 / collapsed=收起成图标条；小窗化是动作，不是持久化状态。 */
  sidebarMode: z.enum(["docked", "collapsed"]).optional(),
  /**
   * Agent 打开网页时的窗口布局（浏览器控制开启的会话，Agent 第一次打开网页前生效）：
   * ask=每次会话询问一次（默认，弹窗里解释两种布局并给选择）；
   * docked=自动把会话收齐到右侧、恢复常规布局（网页占主区）；
   * agentWindow=自动把会话变为小窗（独立 Agent 窗口，ADR-0020）；
   * keep=不动当前布局，也不询问。
   */
  // 首启向导选一次，之后在设置里改；不再有「每次询问」策略（用户决定 m00974）。
  browserOpenLayout: z.enum(["docked", "agentWindow", "keep"]).optional(),
  /** Agent 单次任务最多请求轮数。 */
  agentMaxRounds: z.number().int().min(1).max(500).optional(),
  /** Agent 单次任务最多工具调用次数。 */
  agentMaxToolCalls: z.number().int().min(1).max(2e3).optional(),
  /** 相同工具+参数重复调用的提醒阈值（默认 5）。 */
  agentRepeatToolWarn: z.number().int().min(2).max(50).optional(),
  /** 相同工具+参数重复调用的停止阈值（默认 30）。 */
  agentRepeatToolStop: z.number().int().min(3).max(200).optional(),
  /** 推理强度（空 = 模型默认；取值随模型，持久化到偏好以便重启保持）。 */
  reasoningEffort: z.string().max(64).optional(),
  /** 当前 Agent-Loop id（缺省 = 内置 loop）；自定义 loop 接线后持久化选择。 */
  loopId: z.string().max(64).optional(),
  /** 扩展市场 registry（空 = 关闭在线市场；只接受 http(s)）。 */
  extensionsRegistryUrl: z.string().max(2e3).optional(),
  /** 市场目录签名公钥（base64 SPKI）；配置后强制要求下载的 index.json 带受信 Ed25519 签名。 */
  extensionsRegistryPublicKey: z.string().max(2e3).optional(),
  /** 敏感步骤（登录/支付/不可撤销操作）是否始终强制人工确认（默认 true，写死规则兜底）。 */
  sensitiveAlwaysConfirm: z.boolean().optional(),
  /**
   * 器魂总开关（默认开）。
   *
   * 为什么需要一个开关：她不只是"说话"——她还会收窄本轮的**工具可见面**并拒绝不属于任何一路的调用。
   * 那是实打实的能力削减，用户必须能关掉；否则「她判断错了一次」会变成「整个 Agent 不能用」。
   */
  soulEnabled: z.boolean().optional()
});
var PermissionsSchema = z.object({
  read: z.enum(["allow", "confirm", "deny"]),
  write: z.enum(["allow", "confirm", "deny"]),
  terminal: z.enum(["allow", "confirm", "deny"]),
  network: z.enum(["allow", "confirm", "deny"]),
  /**
   * 浏览器操作（Agent 操控内嵌浏览器）：策略层独立档，比 network 更具体，默认 allow。
   * 必须写进契约：handleTrusted 用本 schema 校验后把 **parsed.data**（z.object 会剥掉未声明字段）交给 handler，
   * 漏了这里，UI 选的 browser=confirm/deny 会在 IPC 边界被静默丢掉、回落默认值。
   */
  browser: z.enum(["allow", "confirm", "deny"]),
  /** 额外授权的工作目录（沙箱根之外）。 */
  workspaceRoots: z.array(z.string().max(1024)).max(20),
  /** 危险命令/敏感路径始终二次确认（不随 allow 放行）。 */
  confirmDangerousAlways: z.boolean()
});
var RuleEntrySchema = z.object({
  /** 全局规则的文件名（AGENTS.md 风格）；项目规则固定名。新建时缺省。 */
  name: z.string().min(1).max(64).optional(),
  scope: z.enum(["global", "workspace"]),
  enabled: z.boolean(),
  content: z.string().max(32768),
  /** 项目规则所属工作区（未给 = 旧行为：settings.workspaceRoot）。 */
  workspaceId: z.string().min(1).max(80).optional()
});
var RulesPayloadSchema = z.object({
  /** 当前全量条目（upsert 语义：按 name+scope 匹配）。 */
  entries: z.array(RuleEntrySchema).max(30),
  /** 需要删除的条目键（scope:name）。 */
  deleted: z.array(z.string().max(80)).max(30).optional()
});
var MemoryAddSchema = z.object({
  content: z.string().min(1).max(5e3),
  category: z.string().min(1).max(40),
  tags: z.array(z.string().max(24)).max(10).optional(),
  importance: z.number().int().min(1).max(10).optional(),
  /** 归属工作区（D1）；缺省 = default。 */
  workspaceId: z.string().min(1).max(120).optional()
});
var MemoryUpdateSchema = z.object({
  id: z.string().min(1),
  content: z.string().min(1).max(5e3).optional(),
  category: z.string().min(1).max(40).optional(),
  tags: z.array(z.string().max(24)).max(10).optional(),
  importance: z.number().int().min(1).max(10).optional()
});
var MemoryDeleteSchema = z.object({ id: z.string().min(1) });
var MemoryReviewSchema = z.object({ apply: z.boolean().optional() }).nullish();
var MemoryMergeSchema = z.object({
  groups: z.array(z.object({ ids: z.array(z.string().min(1)).min(2).max(3), reason: z.string().max(80).optional() })).max(12)
}).optional();
var MemoryGraphSchema = z.object({ at: z.number().int().nonnegative().optional() }).optional();

// packages/contracts/dist/src/scheduledTasks.js
var SCHEDULE_FREQUENCIES = ["once", "daily", "weekdays", "weekly"];
var SCHEDULE_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
var ScheduleIdSchema = z.object({
  id: z.string().regex(SCHEDULE_ID_RE, "\u4EFB\u52A1 id \u5FC5\u987B\u662F\u5C0F\u5199\u5B57\u6BCD/\u6570\u5B57/\u8FDE\u5B57\u7B26")
});
var ScheduleDeleteSchema = ScheduleIdSchema;
var ScheduleRunRequestSchema = ScheduleIdSchema;
var TimeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "\u65F6\u95F4\u5FC5\u987B\u662F HH:mm");
var DateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "\u65E5\u671F\u5FC5\u987B\u662F YYYY-MM-DD");
var ScheduleInputSchema = z.object({
  id: z.string().regex(SCHEDULE_ID_RE).optional(),
  title: z.string().trim().min(1, "\u4EFB\u52A1\u540D\u79F0\u4E0D\u80FD\u4E3A\u7A7A").max(80),
  prompt: z.string().trim().min(1, "\u4EFB\u52A1\u5185\u5BB9\u4E0D\u80FD\u4E3A\u7A7A").max(8e3),
  frequency: z.enum(SCHEDULE_FREQUENCIES),
  time: TimeSchema,
  /** once 必填；其余频率忽略。 */
  date: DateSchema.optional(),
  /** weekly 使用；1=周一 … 7=周日（ISO 顺序，避免 JS 的 0=周日歧义）。 */
  weekdays: z.array(z.number().int().min(1).max(7)).max(7).optional(),
  enabled: z.boolean().optional()
}).superRefine((value, ctx) => {
  if (value.frequency === "once" && !value.date) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["date"], message: "\u5355\u6B21\u4EFB\u52A1\u5FC5\u987B\u9009\u62E9\u65E5\u671F" });
  }
  if (value.frequency === "weekly" && (!value.weekdays || value.weekdays.length === 0)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["weekdays"], message: "\u6BCF\u5468\u4EFB\u52A1\u81F3\u5C11\u9009\u62E9\u4E00\u5929" });
  }
  if (value.weekdays && new Set(value.weekdays).size !== value.weekdays.length) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["weekdays"], message: "\u661F\u671F\u4E0D\u80FD\u91CD\u590D" });
  }
});
var ScheduledTaskSchema = ScheduleInputSchema.and(z.object({
  id: z.string().regex(SCHEDULE_ID_RE),
  enabled: z.boolean(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
  lastRunAt: z.number().int().nonnegative().nullable().optional(),
  nextRunAt: z.number().int().nonnegative().nullable().optional(),
  lastStatus: z.enum(["ok", "error", "running", "missed"]).optional(),
  lastSummary: z.string().max(600).optional(),
  lastSessionId: z.string().max(160).optional(),
  runCount: z.number().int().nonnegative().optional()
}));
var ScheduleRunStatusSchema = z.enum(["running", "ok", "error", "missed"]);
var ScheduleRunSchema = z.object({
  id: z.string().max(80),
  taskId: z.string().max(64),
  taskTitle: z.string().max(80),
  startedAt: z.number().int().nonnegative(),
  finishedAt: z.number().int().nonnegative().optional(),
  status: ScheduleRunStatusSchema,
  sessionId: z.string().max(160).optional(),
  summary: z.string().max(600).optional(),
  error: z.string().max(600).optional(),
  trigger: z.enum(["schedule", "manual", "catchup"])
});
var ScheduleSaveResultSchema = z.object({ ok: z.boolean(), task: ScheduledTaskSchema.optional(), error: z.string().optional() });
var ScheduleListResultSchema = z.object({
  tasks: z.array(ScheduledTaskSchema),
  runs: z.array(ScheduleRunSchema),
  timezoneOffsetMinutes: z.number().int()
});
var ScheduleRunResultSchema = z.object({
  accepted: z.boolean(),
  runId: z.string().optional(),
  sessionId: z.string().optional(),
  error: z.string().optional()
});

// packages/contracts/dist/src/channels/chat.js
var chatChannels = {
  "chat:stream": {
    domain: "chat",
    method: "stream",
    request: ChatStreamSchema,
    sensitive: true
  },
  "chat:steer": {
    domain: "chat",
    method: "steer",
    request: ChatSteerSchema,
    sensitive: true
  },
  "chat:steerCancel": {
    domain: "chat",
    method: "steerCancel",
    request: ChatSteerCancelSchema,
    sensitive: true
  },
  "chat:rollback": {
    domain: "chat",
    method: "rollback",
    request: ChatRollbackSchema,
    sensitive: true
  },
  "chat:renameSession": {
    domain: "chat",
    method: "renameSession",
    request: ChatRenameSessionSchema,
    sensitive: true
  },
  "chat:forkSession": {
    domain: "chat",
    method: "forkSession",
    request: ChatForkSchema,
    sensitive: true
  },
  "chat:saveTimeline": {
    domain: "chat",
    method: "saveTimeline",
    request: ChatSaveTimelineSchema,
    sensitive: true
  },
  "chat:stop": {
    domain: "chat",
    method: "stop",
    request: ChatStopSchema,
    sensitive: true
  },
  "chat:pause": {
    domain: "chat",
    method: "pause",
    request: ChatPauseSchema,
    sensitive: true
  },
  "chat:resume": {
    domain: "chat",
    method: "resume",
    request: ChatResumeSchema,
    sensitive: true
  },
  "perm:pending": {
    domain: "perm",
    method: "pending",
    request: PermPendingSchema,
    sensitive: true
  },
  "perm:respond": {
    domain: "perm",
    method: "respond",
    request: PermRespondSchema,
    sensitive: true
  },
  "chat:history": {
    domain: "chat",
    method: "history",
    request: null,
    sensitive: true
  },
  "chat:sessions": {
    domain: "chat",
    method: "sessions",
    request: null,
    sensitive: true
  },
  "chat:newSession": {
    domain: "chat",
    method: "newSession",
    request: NewSessionSchema,
    sensitive: true
  },
  "chat:switchSession": {
    domain: "chat",
    method: "switchSession",
    request: SessionRefSchema,
    sensitive: true
  },
  "chat:deleteSession": {
    domain: "chat",
    method: "deleteSession",
    request: SessionRefSchema,
    sensitive: true
  },
  "chat:setBrowserControl": {
    domain: "chat",
    method: "setBrowserControl",
    request: BrowserControlSchema,
    sensitive: true
  },
  "chat:compact": {
    domain: "chat",
    method: "compact",
    request: ChatCompactSchema,
    sensitive: true
  }
};

// packages/contracts/dist/src/channels/workspace.js
var workspaceChannels = {
  "fs:readImage": {
    domain: "fs",
    method: "readImage",
    request: ReadImageSchema,
    sensitive: true
  },
  "documents:open": {
    domain: "documents",
    method: "open",
    request: z.object({ path: z.string().min(1).max(2048) }),
    sensitive: true
  },
  "fs:saveImage": {
    domain: "fs",
    method: "saveImage",
    request: SaveImageSchema,
    sensitive: true
  },
  "agents:list": {
    domain: "agents",
    method: "list",
    request: null,
    sensitive: true
  },
  "workspace:list": {
    domain: "workspace",
    method: "list",
    request: null,
    sensitive: true
  },
  "workspace:create": {
    domain: "workspace",
    method: "create",
    request: WorkspaceCreateSchema,
    sensitive: true
  },
  "workspace:bindSession": {
    domain: "workspace",
    method: "bindSession",
    request: BindSessionWorkspaceSchema,
    sensitive: true
  },
  "workspace:select": {
    domain: "workspace",
    method: "select",
    request: WorkspaceIdSchema,
    sensitive: true
  },
  "workspace:rename": {
    domain: "workspace",
    method: "rename",
    request: z.object({ id: z.string().min(1).max(128), name: z.string().min(1).max(64) }),
    sensitive: true
  },
  "workspace:openFolder": {
    domain: "workspace",
    method: "openFolder",
    request: z.object({ id: z.string().min(1).max(128) }),
    sensitive: true
  },
  "workspace:remove": {
    domain: "workspace",
    method: "remove",
    request: WorkspaceIdSchema,
    sensitive: true
  },
  "workspace:status": {
    domain: "workspace",
    method: "status",
    request: WorkspaceStatusSchema,
    sensitive: true
  },
  "worktree:create": {
    domain: "worktree",
    method: "create",
    request: WorktreeSessionSchema,
    sensitive: true
  },
  "worktree:remove": {
    domain: "worktree",
    method: "remove",
    request: WorktreeRemoveSchema,
    sensitive: true
  },
  "worktree:diff": {
    domain: "worktree",
    method: "diff",
    request: WorktreeSessionSchema,
    sensitive: true
  },
  "worktree:merge": {
    domain: "worktree",
    method: "merge",
    request: WorktreeMergeSchema,
    sensitive: true
  }
};

// packages/contracts/dist/src/channels/browser.js
var browserChannels = {
  "browser:navigate": {
    domain: "browser",
    method: "navigate",
    request: BrowserNavigateSchema,
    sensitive: true
  },
  "browser:screenshot": {
    domain: "browser",
    method: "screenshot",
    request: BrowserScreenshotSchema,
    sensitive: true
  },
  "browser:snapshot": {
    domain: "browser",
    method: "snapshot",
    request: null,
    sensitive: true
  },
  "browser:newTab": {
    domain: "browser",
    method: "newTab",
    request: BrowserNewTabSchema,
    sensitive: true
  },
  "browser:closeTab": {
    domain: "browser",
    method: "closeTab",
    request: BrowserTabIdSchema,
    sensitive: true
  },
  "browser:closeTabs": {
    domain: "browser",
    method: "closeTabs",
    request: BrowserCloseTabsSchema,
    sensitive: true
  },
  "browser:duplicateTab": {
    domain: "browser",
    method: "duplicateTab",
    request: BrowserTabIdSchema,
    sensitive: true
  },
  "browser:setTabMuted": {
    domain: "browser",
    method: "setTabMuted",
    request: BrowserTabMuteSchema,
    sensitive: true
  },
  "browser:setTabPinned": {
    domain: "browser",
    method: "setTabPinned",
    request: BrowserTabPinSchema,
    sensitive: true
  },
  "browser:reopenClosedTab": {
    domain: "browser",
    method: "reopenClosedTab",
    request: null,
    sensitive: true
  },
  "browser:listClosedTabs": {
    domain: "browser",
    method: "listClosedTabs",
    request: null,
    sensitive: true
  },
  "browser:reopenClosedTabAt": {
    domain: "browser",
    method: "reopenClosedTabAt",
    request: BrowserClosedTabIndexSchema,
    sensitive: true
  },
  "browser:endTask": {
    domain: "browser",
    method: "endTask",
    request: BrowserSessionIdSchema,
    sensitive: true
  },
  "browser:closeSessionTabs": {
    domain: "browser",
    method: "closeSessionTabs",
    request: BrowserSessionIdSchema,
    sensitive: true
  },
  "browser:selectTab": {
    domain: "browser",
    method: "selectTab",
    request: BrowserTabIdSchema,
    sensitive: true
  },
  "browser:moveTab": {
    domain: "browser",
    method: "moveTab",
    request: BrowserMoveTabSchema,
    sensitive: true
  },
  "browser:resolveFavicon": {
    domain: "browser",
    method: "resolveFavicon",
    request: BrowserResolveFaviconSchema,
    sensitive: true
  },
  "browser:setCornerColor": {
    domain: "browser",
    method: "setCornerColor",
    request: BrowserCornerColorSchema,
    sensitive: true
  },
  "browser:listTasks": {
    domain: "browser",
    method: "listTasks",
    request: null,
    sensitive: true
  },
  "browser:showTask": {
    domain: "browser",
    method: "showTask",
    request: BrowserSessionIdSchema,
    sensitive: true
  },
  "browser:showUserTabs": {
    domain: "browser",
    method: "showUserTabs",
    request: null,
    sensitive: true
  },
  "browser:listTabs": {
    domain: "browser",
    method: "listTabs",
    request: null,
    sensitive: true
  },
  "browser:setOverlay": {
    domain: "browser",
    method: "setOverlay",
    request: BrowserSetOverlaySchema,
    sensitive: true
  },
  "browser:setSidebarWidth": {
    domain: "browser",
    method: "setSidebarWidth",
    request: BrowserSidebarWidthSchema,
    sensitive: true
  },
  "browser:setBottomInset": {
    domain: "browser",
    method: "setBottomInset",
    request: BrowserBottomInsetSchema,
    sensitive: true
  },
  "browser:back": {
    domain: "browser",
    method: "back",
    request: BrowserTabRefSchema,
    sensitive: true
  },
  "browser:forward": {
    domain: "browser",
    method: "forward",
    request: BrowserTabRefSchema,
    sensitive: true
  },
  "browser:reload": {
    domain: "browser",
    method: "reload",
    request: BrowserTabRefSchema,
    sensitive: true
  },
  "browser:setDevToolsPanel": {
    domain: "browser",
    method: "setDevToolsPanel",
    request: BrowserDevToolsPanelSchema,
    sensitive: true
  },
  "browser:toggleDevTools": {
    domain: "browser",
    method: "toggleDevTools",
    request: BrowserDevToolsSchema,
    sensitive: true
  },
  "browser:listExtensions": {
    domain: "browser",
    method: "listExtensions",
    request: null,
    sensitive: true
  },
  "browser:installExtension": {
    domain: "browser",
    method: "installExtension",
    request: BrowserInstallExtensionSchema,
    sensitive: true
  },
  "browser:removeExtension": {
    domain: "browser",
    method: "removeExtension",
    request: z.object({ id: z.string().min(1).max(64) }),
    sensitive: true
  },
  "browser:history": {
    domain: "browser",
    method: "history",
    request: BrowserTabRefSchema,
    sensitive: true
  },
  "browser:historyRemove": {
    domain: "browser",
    method: "historyRemove",
    request: z.object({ urls: z.array(z.string().min(1).max(4096)).min(1).max(500) }),
    sensitive: true
  },
  "browser:downloads": {
    domain: "browser",
    method: "downloads",
    request: null,
    sensitive: true
  },
  "browser:downloadAction": {
    domain: "browser",
    method: "downloadAction",
    request: BrowserDownloadActionSchema,
    sensitive: true
  },
  "bookmarks:list": {
    domain: "bookmarks",
    method: "list",
    request: null,
    sensitive: true
  },
  "bookmarks:add": {
    domain: "bookmarks",
    method: "add",
    request: BookmarkAddSchema,
    sensitive: true
  },
  "bookmarks:remove": {
    domain: "bookmarks",
    method: "remove",
    request: BookmarkRemoveSchema,
    sensitive: true
  },
  "bookmarks:update": {
    domain: "bookmarks",
    method: "update",
    request: BookmarkUpdateSchema,
    sensitive: true
  },
  "browser:savePage": {
    domain: "browser",
    method: "savePage",
    request: SavePageSchema,
    sensitive: true
  },
  // 站点级授权：内核按 origin 判定，这里是用户意图的唯一写入口。
  "browser:grants": {
    domain: "browser",
    method: "grants",
    request: null,
    sensitive: true
  },
  "browser:grantSite": {
    domain: "browser",
    method: "grantSite",
    request: BrowserGrantSiteSchema,
    sensitive: true
  },
  "browser:revokeSite": {
    domain: "browser",
    method: "revokeSite",
    request: BrowserRevokeSiteSchema,
    sensitive: true
  }
};

// packages/contracts/dist/src/channels/settings.js
var settingsChannels = {
  "settings:listModels": {
    domain: "settings",
    method: "listModels",
    request: SettingsListModelsSchema,
    sensitive: true
  },
  "dialog:pickPath": {
    domain: "dialog",
    method: "pickPath",
    request: PickPathSchema,
    sensitive: true
  },
  "settings:getProvider": {
    domain: "settings",
    method: "getProvider",
    request: null,
    sensitive: true
  },
  "settings:setProvider": {
    domain: "settings",
    method: "setProvider",
    request: SettingsProviderSchema,
    sensitive: true
  },
  "window:minimize": {
    domain: "window",
    method: "minimize",
    request: null,
    sensitive: true
  },
  "window:maximize": {
    domain: "window",
    method: "maximize",
    request: null,
    sensitive: true
  },
  "window:close": {
    domain: "window",
    method: "close",
    request: null,
    sensitive: true
  },
  "window:state": {
    domain: "window",
    method: "state",
    request: null,
    sensitive: true
  },
  "settings:getPreferences": {
    domain: "settings",
    method: "getPreferences",
    request: null,
    sensitive: true
  },
  "settings:setPreferences": {
    domain: "settings",
    method: "setPreferences",
    request: PreferencesSchema,
    sensitive: true
  },
  "settings:getPermissions": {
    domain: "settings",
    method: "getPermissions",
    request: null,
    sensitive: true
  },
  "settings:setPermissions": {
    domain: "settings",
    method: "setPermissions",
    request: PermissionsSchema,
    sensitive: true
  },
  "settings:testProvider": {
    domain: "settings",
    method: "testProvider",
    request: SettingsProviderSchema,
    sensitive: true
  },
  "settings:getRules": {
    domain: "settings",
    method: "getRules",
    request: null,
    sensitive: true
  },
  "settings:setRules": {
    domain: "settings",
    method: "setRules",
    request: RulesPayloadSchema,
    sensitive: true
  },
  "settings:getWorkspaceRule": {
    domain: "settings",
    method: "getWorkspaceRule",
    request: z.object({ workspaceId: z.string().min(1).max(80) }),
    sensitive: true
  },
  "settings:diagnostics": {
    domain: "settings",
    method: "diagnostics",
    request: null,
    sensitive: true
  },
  "settings:traces": {
    domain: "settings",
    method: "traces",
    request: z.object({
      sessionId: z.string().min(1).max(120),
      limit: z.number().int().min(1).max(200).optional()
    }),
    sensitive: true
  },
  "settings:about": {
    domain: "settings",
    method: "about",
    request: null,
    sensitive: true
  },
  "settings:openDataDir": {
    domain: "settings",
    method: "openDataDir",
    request: null,
    sensitive: true
  },
  "settings:openDoc": {
    domain: "settings",
    method: "openDoc",
    request: z.object({ doc: z.enum(["license", "privacy"]) }),
    sensitive: false
  },
  "settings:exportBackup": {
    domain: "settings",
    method: "exportBackup",
    request: z.object({ targetDir: z.string().min(1).max(4096).optional() }).optional(),
    sensitive: true
  },
  "settings:exportDiagnostics": {
    domain: "settings",
    method: "exportDiagnostics",
    request: z.object({ targetDir: z.string().min(1).max(4096).optional() }).optional(),
    sensitive: true
  },
  "settings:setApiKey": {
    domain: "settings",
    method: "setApiKey",
    request: ApiKeySchema,
    sensitive: true
  },
  "settings:clearApiKey": {
    domain: "settings",
    method: "clearApiKey",
    request: ProviderRefSchema,
    sensitive: true
  },
  "settings:listProviders": {
    domain: "settings",
    method: "listProviders",
    request: null,
    sensitive: true
  },
  "settings:upsertProvider": {
    domain: "settings",
    method: "upsertProvider",
    request: ProviderItemSchema,
    sensitive: true
  },
  "settings:removeProvider": {
    domain: "settings",
    method: "removeProvider",
    request: ProviderItemIdSchema,
    sensitive: true
  },
  "settings:setActiveProvider": {
    domain: "settings",
    method: "setActiveProvider",
    request: ProviderItemIdSchema,
    sensitive: true
  }
};

// packages/contracts/dist/src/channels/memory.js
var memoryChannels = {
  "memory:list": {
    domain: "memory",
    method: "list",
    request: null,
    sensitive: true
  },
  "memory:add": {
    domain: "memory",
    method: "add",
    request: MemoryAddSchema,
    sensitive: true
  },
  "memory:update": {
    domain: "memory",
    method: "update",
    request: MemoryUpdateSchema,
    sensitive: true
  },
  "memory:delete": {
    domain: "memory",
    method: "delete",
    request: MemoryDeleteSchema,
    sensitive: true
  },
  "memory:graph": {
    domain: "memory",
    method: "graph",
    request: MemoryGraphSchema,
    sensitive: true
  },
  "memory:clear": {
    domain: "memory",
    method: "clear",
    request: null,
    sensitive: true
  },
  "memory:consolidate": {
    domain: "memory",
    method: "consolidate",
    request: null,
    sensitive: true
  },
  "memory:review": {
    domain: "memory",
    method: "review",
    request: MemoryReviewSchema,
    sensitive: true
  },
  "memory:merge": {
    domain: "memory",
    method: "merge",
    request: MemoryMergeSchema,
    sensitive: true
  },
  "memory:export": {
    domain: "memory",
    method: "export",
    request: null,
    sensitive: true
  },
  "rules:candidates": {
    domain: "rules",
    method: "candidates",
    request: z.object({ workspaceId: z.string().min(1).max(80).optional() }).optional(),
    sensitive: true
  },
  "rules:reviewSession": {
    domain: "rules",
    method: "reviewSession",
    request: z.object({ sessionId: z.string().min(1).max(120).optional() }).optional(),
    sensitive: true
  },
  "rules:history": {
    domain: "rules",
    method: "history",
    request: z.object({ limit: z.number().int().min(1).max(100).optional() }).optional(),
    sensitive: true
  },
  "rules:rollback": {
    domain: "rules",
    method: "rollback",
    request: z.object({ id: z.string().min(1).max(80) }),
    sensitive: true
  },
  "rules:learnFromSession": {
    domain: "rules",
    method: "learnFromSession",
    request: z.object({ sessionId: z.string().min(1).max(120).optional() }).optional(),
    sensitive: true
  },
  "rules:acceptCandidate": {
    domain: "rules",
    method: "acceptCandidate",
    request: z.object({
      id: z.string().min(1).max(80),
      target: z.enum(["workspace", "global"]).optional(),
      text: z.string().trim().min(4).max(240).optional()
    }),
    sensitive: true
  },
  "rules:dismissCandidate": {
    domain: "rules",
    method: "dismissCandidate",
    request: z.object({ id: z.string().min(1).max(80) }),
    sensitive: true
  }
};

// packages/contracts/dist/src/channels/extensions.js
var extensionsChannels = {
  "extensions:list": {
    domain: "extensions",
    method: "list",
    request: null,
    sensitive: true
  },
  "extensions:setEnabled": {
    domain: "extensions",
    method: "setEnabled",
    request: ExtensionToggleSchema,
    sensitive: true
  },
  "extensions:remove": {
    domain: "extensions",
    method: "remove",
    request: ExtensionIdSchema,
    sensitive: true
  },
  "extensions:start": {
    domain: "extensions",
    method: "start",
    request: ExtensionIdSchema,
    sensitive: true
  },
  "extensions:stop": {
    domain: "extensions",
    method: "stop",
    request: ExtensionIdSchema,
    sensitive: true
  },
  "extensions:openDir": {
    domain: "extensions",
    method: "openDir",
    request: null,
    sensitive: true
  },
  "extensions:install": {
    domain: "extensions",
    method: "install",
    request: ExtensionInstallSchema,
    sensitive: true
  },
  "extensions:rollback": {
    domain: "extensions",
    method: "rollback",
    request: ExtensionRollbackSchema,
    sensitive: true
  },
  "extensions:trustKey": {
    domain: "extensions",
    method: "trustKey",
    request: ExtensionTrustKeySchema,
    sensitive: true
  },
  "extensions:untrustKey": {
    domain: "extensions",
    method: "untrustKey",
    request: ExtensionUntrustKeySchema,
    sensitive: true
  },
  "extensions:revokeKey": {
    domain: "extensions",
    method: "revokeKey",
    request: ExtensionRevokeKeySchema,
    sensitive: true
  },
  "extensions:setPolicy": {
    domain: "extensions",
    method: "setPolicy",
    request: ExtensionTrustPolicySchema,
    sensitive: true
  },
  "extensions:verify": {
    domain: "extensions",
    method: "verify",
    request: ExtensionIdSchema,
    sensitive: true
  },
  "extensions:catalog": {
    domain: "extensions",
    method: "catalog",
    request: ExtensionCatalogQuerySchema,
    sensitive: true
  },
  "extensions:setRegistry": {
    domain: "extensions",
    method: "setRegistry",
    request: ExtensionRegistryUrlSchema,
    sensitive: true
  },
  "extensions:installFromCatalog": {
    domain: "extensions",
    method: "installFromCatalog",
    request: ExtensionCatalogInstallSchema,
    sensitive: true
  },
  "extensions:viewMessage": {
    domain: "extensions",
    method: "viewMessage",
    request: ExtensionViewMessageSchema,
    sensitive: true
  },
  "skills:list": {
    domain: "skills",
    method: "list",
    request: null,
    sensitive: true
  },
  "skills:reload": {
    domain: "skills",
    method: "reload",
    request: null,
    sensitive: true
  },
  "skills:setEnabled": {
    domain: "skills",
    method: "setEnabled",
    request: SkillToggleSchema,
    sensitive: true
  },
  "skills:remove": {
    domain: "skills",
    method: "remove",
    request: SkillIdSchema,
    sensitive: true
  },
  "skills:openDir": {
    domain: "skills",
    method: "openDir",
    request: null,
    sensitive: true
  },
  "skills:import": {
    domain: "skills",
    method: "import",
    request: z.object({
      sourcePath: z.string().min(1).max(4e3),
      id: z.string().min(1).max(120).optional(),
      overwrite: z.boolean().optional()
    }),
    sensitive: true
  },
  "mcp:list": {
    domain: "mcp",
    method: "list",
    request: null,
    sensitive: true
  },
  "mcp:add": {
    domain: "mcp",
    method: "add",
    request: McpServerSchema,
    sensitive: true
  },
  "mcp:remove": {
    domain: "mcp",
    method: "remove",
    request: McpServerIdSchema,
    sensitive: true
  },
  "mcp:connect": {
    domain: "mcp",
    method: "connect",
    request: McpServerIdSchema,
    sensitive: true
  },
  "mcp:disconnect": {
    domain: "mcp",
    method: "disconnect",
    request: McpServerIdSchema,
    sensitive: true
  }
};

// packages/contracts/dist/src/channels/schedule.js
var scheduleChannels = {
  "schedule:list": {
    domain: "schedule",
    method: "list",
    request: null,
    sensitive: true
  },
  "schedule:save": {
    domain: "schedule",
    method: "save",
    request: ScheduleInputSchema,
    sensitive: true
  },
  "schedule:delete": {
    domain: "schedule",
    method: "delete",
    request: ScheduleDeleteSchema,
    sensitive: true
  },
  "schedule:run": {
    domain: "schedule",
    method: "run",
    request: ScheduleRunRequestSchema,
    sensitive: true
  }
};

// packages/contracts/dist/src/channels/system.js
var systemChannels = {
  "update:status": {
    domain: "update",
    method: "status",
    request: null,
    sensitive: false
  },
  "update:check": {
    domain: "update",
    method: "check",
    request: null,
    sensitive: false
  },
  "update:download": {
    domain: "update",
    method: "download",
    request: null,
    sensitive: false
  },
  "update:install": {
    domain: "update",
    method: "install",
    request: null,
    sensitive: true
  },
  "kernel:events": {
    domain: "kernel",
    method: "events",
    request: KernelEventsSchema,
    sensitive: true
  },
  "kernel:tree": {
    domain: "kernel",
    method: "tree",
    request: KernelTreeSchema,
    sensitive: true
  },
  "kernel:branch": {
    domain: "kernel",
    method: "branch",
    request: KernelBranchSchema,
    sensitive: true
  },
  "kernel:runLog": {
    domain: "kernel",
    method: "runLog",
    request: KernelRunLogSchema,
    sensitive: true
  },
  "kernel:view": {
    domain: "kernel",
    method: "view",
    request: KernelViewSchema,
    sensitive: true
  },
  "soul:state": {
    domain: "soul",
    method: "state",
    request: SoulStateSchema,
    sensitive: true
  },
  /**
   * 核心引擎总览（只读）：内核事件、loop 运行时、工具面、会话、运行日志、写入统计 + 小芽摘要。
   *
   * 为什么单开一条通道而不是让 UI 分别去问五处：
   * 这些数字必须来自**同一时刻**——分开取会出现"工具 48 个、会话 3 个"这种自相矛盾的快照，
   * 用户据此判断"引擎是不是坏了"时会误判。
   */
  "engine:status": {
    domain: "engine",
    method: "status",
    request: null,
    sensitive: true
  },
  "boot:status": {
    domain: "runtime",
    method: "status",
    request: null,
    sensitive: true
  },
  "ui:toast": {
    domain: "ui",
    method: "toast",
    request: z.object({ text: z.string().min(1).max(300), sticky: z.boolean().optional() }),
    sensitive: true
  },
  "terminal:profiles": {
    domain: "terminal",
    method: "profiles",
    request: null,
    sensitive: true
  },
  "terminal:list": {
    domain: "terminal",
    method: "list",
    request: null,
    sensitive: true
  },
  "terminal:open": {
    domain: "terminal",
    method: "open",
    request: TerminalOpenSchema,
    sensitive: true
  },
  "terminal:input": {
    domain: "terminal",
    method: "input",
    request: TerminalInputSchema,
    sensitive: true
  },
  "terminal:run": {
    domain: "terminal",
    method: "run",
    request: TerminalRunSchema,
    sensitive: true
  },
  "terminal:interrupt": {
    domain: "terminal",
    method: "interrupt",
    request: TerminalInterruptSchema,
    sensitive: true
  },
  "terminal:close": {
    domain: "terminal",
    method: "close",
    request: TerminalCloseSchema,
    sensitive: true
  },
  "ask:respond": {
    domain: "ask",
    method: "respond",
    request: AskRespondSchema,
    sensitive: true
  },
  "ui:openPopover": {
    domain: "ui",
    method: "openPopover",
    request: OpenChromePopoverSchema,
    sensitive: true
  },
  "ui:togglePopover": {
    domain: "ui",
    method: "togglePopover",
    request: OpenChromePopoverSchema,
    sensitive: true
  },
  "ui:closePopover": {
    domain: "ui",
    method: "closePopover",
    request: null,
    sensitive: true
  },
  "ui:popoverAction": {
    domain: "ui",
    method: "popoverAction",
    request: ChromePopoverActionSchema,
    sensitive: true
  },
  "ui:setContextMenuSuppressed": {
    domain: "ui",
    method: "setContextMenuSuppressed",
    request: SetContextMenuSuppressedSchema,
    sensitive: true
  },
  "ui:openAgentWindow": {
    domain: "ui",
    method: "openAgentWindow",
    request: OpenAgentWindowSchema,
    sensitive: true
  },
  "ui:openBrowserWindow": {
    domain: "ui",
    method: "openBrowserWindow",
    request: OpenBrowserWindowSchema,
    sensitive: true
  },
  "ui:closeAgentWindow": {
    domain: "ui",
    method: "closeAgentWindow",
    request: null,
    sensitive: true
  },
  "ui:minimizeAgentWindow": {
    domain: "ui",
    method: "minimizeAgentWindow",
    request: null,
    sensitive: true
  },
  "ui:dragAgentWindow": {
    domain: "ui",
    method: "dragAgentWindow",
    request: MoveAgentWindowSchema,
    sensitive: true
  },
  "ui:restoreAgentWindow": {
    domain: "ui",
    method: "restoreAgentWindow",
    request: null,
    sensitive: true
  },
  "ui:moveAgentWindow": {
    domain: "ui",
    method: "moveAgentWindow",
    request: MoveAgentWindowSchema,
    sensitive: true
  },
  "loop:list": {
    domain: "loop",
    method: "list",
    request: null,
    sensitive: true
  },
  "loop:setActive": {
    domain: "loop",
    method: "setActive",
    request: LoopSetActiveSchema,
    sensitive: true
  },
  "loop:reload": {
    domain: "loop",
    method: "reload",
    request: null,
    sensitive: true
  },
  "loop:get": {
    domain: "loop",
    method: "get",
    request: LoopGetSchema,
    sensitive: true
  },
  "loop:save": {
    domain: "loop",
    method: "save",
    request: LoopSaveSchema,
    sensitive: true
  },
  "loop:delete": {
    domain: "loop",
    method: "delete",
    request: LoopDeleteSchema,
    sensitive: true
  },
  "terminal:history": {
    domain: "terminal",
    method: "history",
    request: TerminalHistorySchema,
    sensitive: true
  },
  "terminal:diagnose": {
    domain: "terminal",
    method: "diagnose",
    request: null,
    sensitive: true
  }
};

// packages/contracts/dist/src/channels/shortcuts.js
var shortcutsChannels = {
  "shortcuts:list": {
    domain: "shortcuts",
    method: "list",
    request: null,
    sensitive: true
  },
  "shortcuts:add": {
    domain: "shortcuts",
    method: "add",
    request: ShortcutAddSchema,
    sensitive: true
  },
  "shortcuts:update": {
    domain: "shortcuts",
    method: "update",
    request: ShortcutUpdateSchema,
    sensitive: true
  },
  "shortcuts:remove": {
    domain: "shortcuts",
    method: "remove",
    request: ShortcutRemoveSchema,
    sensitive: true
  },
  "shortcuts:pin": {
    domain: "shortcuts",
    method: "pin",
    request: ShortcutPinSchema,
    sensitive: true
  }
};

// packages/contracts/dist/src/channels/index.js
var grouped = {
  ...chatChannels,
  ...workspaceChannels,
  ...browserChannels,
  ...settingsChannels,
  ...memoryChannels,
  ...extensionsChannels,
  ...scheduleChannels,
  ...systemChannels,
  ...shortcutsChannels
};
var CHANNEL_ORDER = [
  "chat:stream",
  "chat:steer",
  "chat:steerCancel",
  "chat:rollback",
  "chat:renameSession",
  "chat:forkSession",
  "fs:readImage",
  "documents:open",
  "fs:saveImage",
  "chat:saveTimeline",
  "chat:stop",
  "chat:pause",
  "chat:resume",
  "perm:pending",
  "perm:respond",
  "agents:list",
  "boot:status",
  "browser:navigate",
  "browser:screenshot",
  "browser:snapshot",
  "browser:newTab",
  "browser:closeTab",
  "browser:closeTabs",
  "browser:duplicateTab",
  "browser:setTabMuted",
  "browser:setTabPinned",
  "browser:reopenClosedTab",
  "browser:listClosedTabs",
  "browser:reopenClosedTabAt",
  "browser:endTask",
  "browser:closeSessionTabs",
  "browser:selectTab",
  "browser:moveTab",
  "browser:resolveFavicon",
  "browser:setCornerColor",
  "browser:listTasks",
  "browser:showTask",
  "browser:showUserTabs",
  "browser:listTabs",
  "browser:setOverlay",
  "ui:toast",
  "settings:listModels",
  "dialog:pickPath",
  "browser:setSidebarWidth",
  "browser:setBottomInset",
  "memory:list",
  "memory:add",
  "memory:update",
  "memory:delete",
  "memory:graph",
  "memory:clear",
  "memory:consolidate",
  "memory:review",
  "memory:merge",
  "memory:export",
  "chat:history",
  "settings:getProvider",
  "settings:setProvider",
  "window:minimize",
  "window:maximize",
  "window:close",
  "window:state",
  "settings:getPreferences",
  "settings:setPreferences",
  "settings:getPermissions",
  "settings:setPermissions",
  "settings:testProvider",
  "settings:getRules",
  "settings:setRules",
  "settings:getWorkspaceRule",
  "rules:candidates",
  "rules:reviewSession",
  "rules:history",
  "rules:rollback",
  "rules:learnFromSession",
  "rules:acceptCandidate",
  "rules:dismissCandidate",
  "settings:diagnostics",
  "settings:traces",
  "settings:about",
  "settings:openDataDir",
  "settings:openDoc",
  "update:status",
  "update:check",
  "update:download",
  "update:install",
  "settings:exportBackup",
  "settings:exportDiagnostics",
  "browser:back",
  "browser:forward",
  "browser:reload",
  "browser:setDevToolsPanel",
  "browser:toggleDevTools",
  "browser:listExtensions",
  "browser:installExtension",
  "browser:removeExtension",
  "browser:history",
  "browser:historyRemove",
  "browser:downloads",
  "browser:downloadAction",
  "settings:setApiKey",
  "settings:clearApiKey",
  "settings:listProviders",
  "settings:upsertProvider",
  "settings:removeProvider",
  "settings:setActiveProvider",
  "chat:sessions",
  "chat:newSession",
  "chat:switchSession",
  "chat:deleteSession",
  "chat:setBrowserControl",
  "workspace:list",
  "workspace:create",
  "workspace:bindSession",
  "workspace:select",
  "workspace:rename",
  "workspace:openFolder",
  "workspace:remove",
  "workspace:status",
  "worktree:create",
  "worktree:remove",
  "worktree:diff",
  "worktree:merge",
  "extensions:list",
  "extensions:setEnabled",
  "extensions:remove",
  "extensions:start",
  "extensions:stop",
  "extensions:openDir",
  "extensions:install",
  "extensions:rollback",
  "extensions:trustKey",
  "extensions:untrustKey",
  "extensions:revokeKey",
  "extensions:setPolicy",
  "extensions:verify",
  "extensions:catalog",
  "extensions:setRegistry",
  "extensions:installFromCatalog",
  "extensions:viewMessage",
  "skills:list",
  "skills:reload",
  "skills:setEnabled",
  "skills:remove",
  "skills:openDir",
  "skills:import",
  "mcp:list",
  "mcp:add",
  "mcp:remove",
  "mcp:connect",
  "mcp:disconnect",
  "terminal:profiles",
  "terminal:list",
  "terminal:open",
  "terminal:input",
  "terminal:run",
  "terminal:interrupt",
  "terminal:close",
  "ask:respond",
  "ui:openPopover",
  "ui:togglePopover",
  "ui:closePopover",
  "ui:popoverAction",
  "ui:setContextMenuSuppressed",
  "ui:openAgentWindow",
  "ui:openBrowserWindow",
  "ui:closeAgentWindow",
  "ui:minimizeAgentWindow",
  "ui:dragAgentWindow",
  "ui:restoreAgentWindow",
  "ui:moveAgentWindow",
  "chat:compact",
  "loop:list",
  "loop:setActive",
  "loop:reload",
  "loop:get",
  "loop:save",
  "loop:delete",
  "schedule:list",
  "schedule:save",
  "schedule:delete",
  "schedule:run",
  "bookmarks:list",
  "bookmarks:add",
  "bookmarks:remove",
  "bookmarks:update",
  "shortcuts:list",
  "shortcuts:add",
  "shortcuts:update",
  "shortcuts:remove",
  "shortcuts:pin",
  "browser:savePage",
  "terminal:history",
  "terminal:diagnose",
  "browser:grants",
  "browser:grantSite",
  "browser:revokeSite",
  "soul:state",
  "engine:status",
  "kernel:events",
  "kernel:view",
  "kernel:runLog",
  "kernel:tree",
  "kernel:branch"
];
var CHANNEL_BINDINGS = Object.fromEntries(CHANNEL_ORDER.map((channel) => {
  const binding = grouped[channel];
  if (!binding)
    throw new Error(`\u901A\u9053\u7F3A\u5C11\u7ED1\u5B9A\uFF1A${channel}`);
  return [channel, binding];
}));

// packages/contracts/dist/src/omnibox.js
function buildSearchUrl(query, engine = "bing") {
  const q = encodeURIComponent(query.trim());
  switch (engine) {
    case "google":
      return `https://www.google.com/search?q=${q}`;
    case "baidu":
      return `https://www.baidu.com/s?wd=${q}`;
    case "bing":
    default:
      return `https://www.bing.com/search?q=${q}`;
  }
}

// packages/core/dist/preferences.js
var AnimationsSchema = PreferencesSchema.shape.animations;

// packages/core/dist/permissions.js
var PermissionDecisionSchema = z.enum(["allow", "confirm", "deny"]);
var PermissionsSchema2 = z.object({
  read: PermissionDecisionSchema,
  write: PermissionDecisionSchema,
  terminal: PermissionDecisionSchema,
  network: PermissionDecisionSchema,
  /**
   * 浏览器操作（Agent 操控内嵌浏览器）：策略层独立档位，比 network 更具体。
   * 沙箱层不新增档位——browser 工具在沙箱仍按 network（L4）判定，见 services/chat.ts 的 kindOfTool。
   */
  browser: PermissionDecisionSchema,
  workspaceRoots: z.array(z.string().max(1024)).max(20),
  confirmDangerousAlways: z.boolean()
});
var DEFAULT_PERMISSIONS = {
  read: "allow",
  write: "confirm",
  terminal: "confirm",
  network: "confirm",
  // 浏览器操作默认 allow：会话级「浏览器控制」开关已是显式授权（默认关），每步再确认属于重复授权。
  // 兜底仍在：登录 / 支付 / 不可撤销动作由 sensitiveSteps 逐次强制确认（browser=allow 不放行敏感步骤）。
  browser: "allow",
  workspaceRoots: [],
  confirmDangerousAlways: true
};
function mergePermissions(raw) {
  const merged = { ...DEFAULT_PERMISSIONS, ...typeof raw === "object" && raw !== null ? raw : {} };
  const parsed = PermissionsSchema2.safeParse(merged);
  if (!parsed.success) {
    const detail = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("\uFF1B");
    throw new Error(`\u6743\u9650\u914D\u7F6E\u975E\u6CD5\uFF1A${detail}`);
  }
  const roots = [...new Set(parsed.data.workspaceRoots.map((r) => r.trim()).filter(Boolean))];
  return { ...parsed.data, workspaceRoots: roots };
}
function categoryForToolPermissions(permissions) {
  if (!permissions)
    return "read";
  if (permissions.browser)
    return "browser";
  if (permissions.terminal)
    return "terminal";
  if (permissions.network)
    return "network";
  if (permissions.write)
    return "write";
  return "read";
}
function decisionFor(permissions, category) {
  return permissions[category];
}
var SANDBOX_LEVELS = {
  0: "L0_READ",
  1: "L1_INSPECT",
  2: "L2_WRITE",
  3: "L3_EXEC",
  4: "L4_NETWORK",
  5: "L5_SYSTEM"
};
var PERMISSION_LEVELS = [
  {
    level: 0,
    name: SANDBOX_LEVELS[0],
    zh: "\u8BFB\u53D6",
    en: "read",
    description: "\u8BFB\u53D6\u5DE5\u4F5C\u76EE\u5F55\u5185\u6587\u4EF6\u5185\u5BB9\uFF08\u65E0\u526F\u4F5C\u7528\uFF09"
  },
  {
    level: 1,
    name: SANDBOX_LEVELS[1],
    zh: "\u67E5\u770B/\u63A2\u6D4B",
    en: "inspect",
    description: "\u9875\u9762\u5FEB\u7167\u3001\u5217\u8868\u3001\u72B6\u6001\u3001\u5386\u53F2\u7B49\u53EA\u8BFB\u63A2\u6D4B\uFF08\u4ECD\u65E0\u526F\u4F5C\u7528\uFF09"
  },
  {
    level: 2,
    name: SANDBOX_LEVELS[2],
    zh: "\u5199\u5165",
    en: "write",
    description: "\u65B0\u5EFA\u3001\u4FEE\u6539\u3001\u5220\u9664\u5DE5\u4F5C\u533A\u5185\u6587\u4EF6"
  },
  {
    level: 3,
    name: SANDBOX_LEVELS[3],
    zh: "\u6267\u884C\u547D\u4EE4",
    en: "exec",
    description: "\u5728\u672C\u673A\u8FD0\u884C\u547D\u4EE4\u884C\u7A0B\u5E8F\uFF08\u526F\u4F5C\u7528\u53D6\u51B3\u4E8E\u547D\u4EE4\uFF09"
  },
  {
    level: 4,
    name: SANDBOX_LEVELS[4],
    zh: "\u7F51\u7EDC\u8BBF\u95EE",
    en: "network",
    description: "\u6293\u53D6\u7F51\u9875\u3001\u8C03\u7528\u5916\u90E8\u670D\u52A1\u3001\u6D4F\u89C8\u5668\u5BFC\u822A\u4E0E\u70B9\u51FB"
  },
  {
    level: 5,
    name: SANDBOX_LEVELS[5],
    zh: "\u7CFB\u7EDF\u7EA7",
    en: "system",
    description: "\u7CFB\u7EDF/\u4E0D\u53EF\u5F52\u7C7B\u64CD\u4F5C\uFF1A\u9ED8\u8BA4\u5F3A\u5236\u62D2\u7EDD\uFF08fail-closed\uFF09"
  }
];

// packages/core/dist/rules.js
var RULES_MAX_FILE_BYTES = 32 * 1024;
var RULES_MAX_TOTAL_BYTES = 64 * 1024;

// packages/core/dist/memory/fact.js
var DEFAULT_WORKSPACE_ID = "default";
function createFact(partial) {
  const now = Date.now();
  return {
    id: partial.id,
    content: partial.content,
    category: partial.category,
    tags: partial.tags ?? [],
    importance: clamp(partial.importance ?? 5, 1, 10),
    timestamp: partial.timestamp ?? now,
    lastAccessed: partial.lastAccessed ?? now,
    links: partial.links ?? [],
    backlinks: partial.backlinks ?? [],
    repeated: partial.repeated ?? 0,
    layer: partial.layer ?? "working",
    accessCount: partial.accessCount ?? 0,
    confidence: clamp(partial.confidence ?? 0.8, 0, 1),
    source: partial.source ?? "t5-memory",
    status: partial.status ?? "active",
    archivedAt: partial.archivedAt,
    mergeTrail: partial.mergeTrail ?? [],
    // agentId 保持可选（旧数据/单 agent 场景不写字段，减小持久化体积）；
    // crossAgentLinks 恒有数组，读取方无需到处判空。
    agentId: partial.agentId,
    crossAgentLinks: partial.crossAgentLinks ?? [],
    workspaceId: partial.workspaceId ?? DEFAULT_WORKSPACE_ID,
    provenance: partial.provenance,
    validFrom: partial.validFrom,
    invalidatedAt: partial.invalidatedAt,
    supersededBy: partial.supersededBy,
    supersedes: partial.supersedes ?? [],
    conflictsWith: partial.conflictsWith
  };
}
function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

// packages/core/dist/memory/fiveGate.js
var THRESHOLD_DEDUPE = 0.75;
var THRESHOLD_LINK = 0.7;
var THRESHOLD_MERGE = 0.68;
var THRESHOLD_CAPACITY_MAX = 2e3;
function jaccardCJK(a, b) {
  const setA = tokenSet(a);
  const setB = tokenSet(b);
  let inter = 0;
  for (const t of setA) {
    if (setB.has(t))
      inter++;
  }
  const union = setA.size + setB.size - inter;
  return union === 0 ? 0 : inter / union;
}
function sharedBigrams(a, b) {
  const bigrams = (s) => {
    const out = /* @__PURE__ */ new Set();
    const runs = s.match(/[\u4e00-\u9fff\u3400-\u4dbf]+/g) ?? [];
    for (const run of runs) {
      for (let i = 0; i + 1 < run.length; i += 1)
        out.add(run.slice(i, i + 2));
    }
    for (const word of s.split(/[^a-zA-Z0-9]+/)) {
      if (word.length >= 2)
        out.add(word.toLowerCase());
    }
    return out;
  };
  const setA = bigrams(a);
  const setB = bigrams(b);
  let inter = 0;
  for (const token of setA)
    if (setB.has(token))
      inter += 1;
  return inter;
}
function tokenSet(s) {
  const set = /* @__PURE__ */ new Set();
  const cjkChars = s.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) ?? [];
  for (let i = 0; i < cjkChars.length; i++) {
    const ch = cjkChars[i];
    if (ch)
      set.add(ch);
    if (i + 1 < cjkChars.length) {
      const pair = ch + cjkChars[i + 1];
      if (pair)
        set.add(pair);
    }
  }
  const words = s.split(/[^a-zA-Z]+/).filter((w) => w.length >= 2);
  for (const w of words) {
    set.add(w.toLowerCase());
  }
  return set;
}
function gateDedupe(existing, incoming, threshold = THRESHOLD_DEDUPE) {
  for (const f of existing) {
    const sim = jaccardCJK(incoming.content, f.content);
    if (sim >= threshold) {
      return { duplicate: true, hit: f };
    }
  }
  return { duplicate: false };
}
function gateMerge(existing, incoming, threshold = THRESHOLD_MERGE) {
  const incomingAgent = agentOf(incoming);
  for (const f of existing) {
    if (agentOf(f) !== incomingAgent)
      continue;
    const sim = jaccardCJK(incoming.content, f.content);
    if (sim > threshold) {
      return { mergeInto: f };
    }
  }
  return {};
}
function gateLink(existing, incoming, threshold = THRESHOLD_LINK) {
  const linked = [];
  for (const f of existing) {
    const tagOverlap = f.tags.some((t) => incoming.tags.includes(t));
    const sim = jaccardCJK(incoming.content, f.content);
    if (tagOverlap || sim > threshold) {
      linked.push(f.id);
      if (!f.links.includes(incoming.id))
        f.links.push(incoming.id);
      if (!f.backlinks.includes(incoming.id))
        f.backlinks.push(incoming.id);
      if (!incoming.links.includes(f.id))
        incoming.links.push(f.id);
      if (!incoming.backlinks.includes(f.id))
        incoming.backlinks.push(f.id);
    }
  }
  return { linked };
}
function gateCrossAgent(existing, incoming, agentId = DEFAULT_AGENT_ID, threshold = THRESHOLD_DEDUPE) {
  const incomingAgent = normalAgent(agentId);
  const pointers = [];
  for (const fact of existing) {
    if (agentOf(fact) === incomingAgent)
      continue;
    if (jaccardCJK(incoming.content, fact.content) >= threshold) {
      pointers.push(fact);
    }
  }
  return { crossAgent: pointers.length > 0, pointers };
}
var DEFAULT_AGENT_ID = "loopsoar";
function agentOf(fact) {
  return normalAgent(fact.agentId);
}
function normalAgent(agentId) {
  const value = typeof agentId === "string" ? agentId.trim() : "";
  return value.length > 0 ? value : DEFAULT_AGENT_ID;
}
function effectiveWeight(fact, nowMs2) {
  const msPerDay = 1e3 * 60 * 60 * 24;
  const daysSinceAccess = Math.max(0, (nowMs2 - fact.lastAccessed) / msPerDay);
  const decay = Math.exp(-daysSinceAccess / 5);
  const importanceNorm = Math.max(1, Math.min(10, fact.importance)) / 10;
  return decay * importanceNorm * (1 + 0);
}
function effectiveValue(fact, nowMs2) {
  const usageBoost = 1 + Math.min(0.5, 0.1 * Math.log1p(Math.max(0, fact.accessCount)));
  return effectiveWeight(fact, nowMs2) * fact.confidence * (1 + fact.repeated) * usageBoost;
}
function gateCapacity(facts, max = THRESHOLD_CAPACITY_MAX) {
  if (facts.length <= max) {
    return { archived: [], keep: facts.slice() };
  }
  const nowMs2 = Date.now();
  const sorted = facts.slice().sort((a, b) => effectiveValue(a, nowMs2) - effectiveValue(b, nowMs2));
  const toArchive = sorted.length - max;
  const archived = sorted.slice(0, toArchive);
  const keep = sorted.slice(toArchive);
  for (const f of archived) {
    f.status = `archived:${f.category}`;
    f.archivedAt = nowMs2;
  }
  return { archived, keep };
}

// packages/core/dist/memory/supersede.js
var CHANGE_MARKER = /(改为|改成|换成|改用|不再|停止使用|取消|废弃|弃用|替代|instead of|switch(?:ed)? to|no longer|deprecated)/i;
var NEGATION = /(不|没|别|无需|禁止|不要)/;
var NUMBER = /\d+/g;
function numbersOf(text) {
  return new Set(text.match(NUMBER) ?? []);
}
function detectSupersede(incoming, existing) {
  const text = incoming.content.trim();
  if (!text)
    return [];
  const hasMarker = CHANGE_MARKER.test(text);
  const incomingNeg = NEGATION.test(text);
  const incomingNumbers = numbersOf(text);
  const out = [];
  for (const fact of existing) {
    if (fact.status !== "active" || fact.invalidatedAt)
      continue;
    if (fact.category !== incoming.category)
      continue;
    const similarity = jaccardCJK(text, fact.content);
    const factNeg = NEGATION.test(fact.content);
    const factNumbers = numbersOf(fact.content);
    const numberChanged = incomingNumbers.size > 0 && factNumbers.size > 0 && [...incomingNumbers].some((n) => !factNumbers.has(n)) && similarity >= 0.45;
    if (numberChanged && (hasMarker || similarity >= 0.6)) {
      out.push({ fact, reason: "number", similarity });
      continue;
    }
    if (hasMarker && similarity >= 0.5) {
      out.push({ fact, reason: "marker", similarity });
      continue;
    }
    if (incomingNeg !== factNeg && similarity >= 0.7) {
      out.push({ fact, reason: "negation", similarity });
    }
  }
  return out;
}

// packages/core/dist/memory/ranker.js
var HYBRID_WEIGHTS = { activation: 0.55, similarity: 0.35, exact: 0.1, graph: 0.05 };
var DISTANCE_WEIGHTS = { activation: 0.75, similarity: 0.25 };
var SIMILARITY_BASE = 0.2;
var TAG_BONUS = 0.15;
var DEFAULT_RANK_MIN_SCORE = 0.02;
var DEFAULT_MIN_SIMILARITY = 0.05;
var DEFAULT_L2_PENALTY = 0.85;
function clamp01(value) {
  if (!Number.isFinite(value))
    return 0;
  return Math.max(0, Math.min(1, value));
}
function coldStartActivation(value) {
  return clamp01(value ?? 0);
}
function scoreOf(candidate, mode, l2Penalty, minSimilarity, includeL3, requireQualification) {
  const similarity = clamp01(candidate.similarity);
  const band = candidate.band ?? "L1";
  const exact = Boolean(candidate.exact ?? candidate.tagHit);
  const tagHit = Boolean(candidate.tagHit);
  if (mode === "similarity") {
    const score2 = (candidate.value ?? 0) * (SIMILARITY_BASE + similarity) + (tagHit ? TAG_BONUS : 0);
    const reasons2 = [similarity > 0 ? "lexical" : "tag"];
    if (exact)
      reasons2.push("exact");
    return { id: candidate.id, score: score2, reasons: reasons2 };
  }
  if (requireQualification && !exact && similarity < minSimilarity)
    return null;
  if (band === "L3" && !exact && !includeL3)
    return null;
  const activation = clamp01(candidate.activation ?? coldStartActivation(candidate.value));
  const graph = clamp01(candidate.graph ?? 0);
  const raw = mode === "hybrid" ? HYBRID_WEIGHTS.activation * activation + HYBRID_WEIGHTS.similarity * similarity + HYBRID_WEIGHTS.exact * (exact ? 1 : 0) + HYBRID_WEIGHTS.graph * graph : DISTANCE_WEIGHTS.activation * activation + DISTANCE_WEIGHTS.similarity * similarity;
  const reasons = [];
  if (similarity > 0)
    reasons.push("lexical");
  if (exact)
    reasons.push("exact");
  if (candidate.activation === void 0)
    reasons.push("cold-start");
  else
    reasons.push("activation");
  if (graph > 0)
    reasons.push("graph");
  let score = raw;
  if (band === "L2") {
    score *= l2Penalty;
    reasons.push("band:L2");
  }
  return { id: candidate.id, score, reasons };
}
function rankMemory(candidates, opts = {}) {
  const mode = opts.mode ?? "similarity";
  const limit = Math.max(1, Math.floor(opts.limit ?? 6));
  const minScore = opts.minScore ?? DEFAULT_RANK_MIN_SCORE;
  const l2Penalty = opts.l2Penalty ?? DEFAULT_L2_PENALTY;
  const minSimilarity = Math.max(0, opts.minSimilarity ?? DEFAULT_MIN_SIMILARITY);
  const includeL3 = Boolean(opts.includeL3);
  const requireQualification = opts.requireQualification !== false;
  const scored = [];
  for (const candidate of candidates) {
    const hit2 = scoreOf(candidate, mode, l2Penalty, minSimilarity, includeL3, requireQualification);
    if (hit2 && hit2.score > minScore)
      scored.push(hit2);
  }
  scored.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  return scored.slice(0, limit);
}

// packages/core/dist/memory/store.js
var USAGE_EVENT_CAP = 50;
var GHOST_IDLE_DAYS = 90;
var GHOST_MAX_CHARS = 120;
var MAX_ARCHIVED = 2e3;
var MemoryStore = class {
  opts;
  facts = [];
  archived = [];
  usage = {};
  seq = 0;
  constructor(opts = {}) {
    this.opts = opts;
  }
  now() {
    return this.opts.now ? this.opts.now() : Date.now();
  }
  snapshot() {
    const usage = {};
    for (const [key, events] of Object.entries(this.usage))
      usage[key] = [...events];
    return { facts: [...this.facts], archived: [...this.archived], usage };
  }
  /** 外部编辑同步：按 id 覆盖或插入（归档态由 fact 自身决定）。 */
  upsert(fact) {
    this.facts = this.facts.filter((item) => item.id !== fact.id);
    this.archived = this.archived.filter((item) => item.id !== fact.id);
    const archived = Boolean(fact.archivedAt) || fact.status !== "active";
    (archived ? this.archived : this.facts).push(fact);
    this.seq = Math.max(this.seq, this.facts.length + this.archived.length);
  }
  /** 从持久化状态恢复（文件损坏时由壳层保证传入空状态）。 */
  restore(state) {
    this.facts = Array.isArray(state?.facts) ? state.facts : [];
    this.archived = Array.isArray(state?.archived) ? state.archived : [];
    this.usage = {};
    for (const [key, events] of Object.entries(state?.usage ?? {})) {
      if (Array.isArray(events))
        this.usage[key] = events.slice(-USAGE_EVENT_CAP);
    }
    for (const fact of [...this.facts, ...this.archived]) {
      if (!fact.workspaceId)
        fact.workspaceId = DEFAULT_WORKSPACE_ID;
      if (!fact.provenance) {
        fact.provenance = { trust: "user", capturedBy: "user", workspaceId: fact.workspaceId };
      } else if (!fact.provenance.trust) {
        fact.provenance.trust = "user";
      }
    }
    this.seq = this.facts.length + this.archived.length;
  }
  size() {
    return this.facts.length;
  }
  /** 归档区上限：防止长期运行后无界增长（只裁剪最旧归档，不影响活跃记忆）。 */
  trimArchived() {
    const overflow = this.archived.length - MAX_ARCHIVED;
    if (overflow > 0)
      this.archived.splice(0, overflow);
  }
  /**
   * 写入候选（Mem0 式「抽取后写入」）：
   * ⓪ 第 5 闸（跨 agent）：同内容但归属不同 agent → 不去重/不合并，新增条目 + 双向 crossAgentLinks 指针；
   * ① 去重命中 → 命中项 repeated+1、lastAccessed 刷新（不新增）；
   * ② 合并命中（无 tags 且高相似）→ 合并内容与标签、记录 mergeTrail；
   * ③ 否则新增；④ 建链；⑤ 容量超限软归档。
   * 返回本次动作明细（供 UI/审计展示）。
   */
  write(candidates) {
    const nowMs2 = this.now();
    const defaultAgent = this.opts.agentId ?? DEFAULT_AGENT_ID;
    const defaultWorkspace = this.opts.workspaceId ?? DEFAULT_WORKSPACE_ID;
    const added = [];
    const merged = [];
    const deduped = [];
    let linked = 0;
    let crossAgent = 0;
    const superseded = [];
    for (const candidate of candidates) {
      const content = candidate.content.trim();
      if (!content)
        continue;
      const workspaceId = candidate.workspaceId ?? defaultWorkspace;
      const scoped = this.facts.filter((f) => (f.workspaceId ?? DEFAULT_WORKSPACE_ID) === workspaceId);
      const incoming = createFact({
        id: `mem-${++this.seq}-${nowMs2.toString(36)}`,
        content,
        category: candidate.category,
        tags: candidate.tags ?? [],
        importance: candidate.importance ?? 5,
        lastAccessed: nowMs2,
        source: candidate.source ?? "chat",
        layer: candidate.layer ?? "semantic",
        agentId: candidate.agentId ?? defaultAgent,
        crossAgentLinks: [],
        workspaceId,
        provenance: candidate.provenance ?? { trust: "user", workspaceId }
      });
      const cross = gateCrossAgent(scoped, incoming, incoming.agentId ?? defaultAgent);
      if (cross.crossAgent) {
        for (const pointer of cross.pointers) {
          pointer.crossAgentLinks = pointer.crossAgentLinks ?? [];
          if (!pointer.crossAgentLinks.includes(incoming.id))
            pointer.crossAgentLinks.push(incoming.id);
          if (!incoming.crossAgentLinks.includes(pointer.id))
            incoming.crossAgentLinks.push(pointer.id);
        }
        crossAgent += cross.pointers.length;
        this.facts.push(incoming);
        added.push(incoming);
        continue;
      }
      const replaceable = detectSupersede(incoming, scoped.filter((f) => f.id !== incoming.id && f.status === "active" && !f.invalidatedAt));
      for (const hit2 of replaceable) {
        const old = hit2.fact;
        old.invalidatedAt = nowMs2;
        old.supersededBy = incoming.id;
        old.status = `invalidated:${old.category}`;
        incoming.supersedes = [...incoming.supersedes ?? [], old.id];
        superseded.push(old.id);
      }
      const activeScoped = scoped.filter((f) => f.status === "active" && !f.invalidatedAt);
      const dedupe = gateDedupe(activeScoped, incoming);
      if (dedupe.duplicate && dedupe.hit) {
        dedupe.hit.repeated += 1;
        dedupe.hit.lastAccessed = nowMs2;
        dedupe.hit.confidence = Math.min(1, dedupe.hit.confidence + 0.05);
        deduped.push({ id: dedupe.hit.id, content: dedupe.hit.content });
        continue;
      }
      const merge = gateMerge(activeScoped, incoming);
      if (merge.mergeInto) {
        const target = merge.mergeInto;
        target.content = `${target.content}\uFF1B${incoming.content}`;
        target.tags = [.../* @__PURE__ */ new Set([...target.tags, ...incoming.tags])];
        target.lastAccessed = nowMs2;
        target.repeated += 1;
        target.mergeTrail.push({ mergedAt: nowMs2, reason: `\u76F8\u4F3C\u5EA6\u5408\u5E76\uFF08${incoming.source}\uFF09` });
        merged.push({ into: target.id, content: incoming.content });
        continue;
      }
      this.facts.push(incoming);
      added.push(incoming);
      const link = gateLink(activeScoped.filter((f) => f.id !== incoming.id), incoming);
      linked += link.linked.length;
    }
    const archivedIds = [];
    const cap = this.opts.capacity ?? THRESHOLD_CAPACITY_MAX;
    const workspaces = new Set(this.facts.map((f) => f.workspaceId ?? DEFAULT_WORKSPACE_ID));
    for (const ws of workspaces) {
      const group = this.facts.filter((f) => (f.workspaceId ?? DEFAULT_WORKSPACE_ID) === ws);
      if (group.length <= cap)
        continue;
      const result = gateCapacity(group, cap);
      const keepIds = new Set(result.keep.map((f) => f.id));
      this.facts = this.facts.filter((f) => (f.workspaceId ?? DEFAULT_WORKSPACE_ID) !== ws || keepIds.has(f.id));
      for (const fact of result.archived) {
        this.archived.push(fact);
        archivedIds.push(fact.id);
      }
    }
    this.trimArchived();
    return {
      added,
      merged,
      deduped,
      archived: archivedIds,
      linked,
      crossAgent,
      superseded
    };
  }
  /** 记录一次使用事件（E-M1）：mention 1.0 / tool 0.8 / search 0.6 / view 0.3。 */
  recordUsage(key, kind, at = this.now()) {
    const weight = kind === "mention" ? 1 : kind === "tool" ? 0.8 : kind === "search" ? 0.6 : 0.3;
    const events = this.usage[key] ?? [];
    events.push({ at, w: weight, kind });
    if (events.length > USAGE_EVENT_CAP)
      events.splice(0, events.length - USAGE_EVENT_CAP);
    this.usage[key] = events;
  }
  /**
   * 后台巩固（D3 后半）：
   *  ① 合并近似重复（同工作区同 category、无 tags、相似度 ≥0.9）——历史数据里常见；
   *  ② 把「长期未用 + 低价值 + 从未被检索」的条目软归档（不物理删除）；
   * 返回报告供 UI/日志展示。
   */
  consolidate(nowMs2 = this.now(), opts = {}) {
    const maxAgeDays = opts.maxAgeDays ?? 180;
    const minValue = opts.minValue ?? 0.02;
    const inScope = (fact) => !opts.workspaceId || (fact.workspaceId ?? DEFAULT_WORKSPACE_ID) === opts.workspaceId;
    const scanned = this.facts.filter(inScope).length;
    let merged = 0;
    const pool = this.facts.filter(inScope);
    for (let i = 0; i < pool.length; i += 1) {
      const keep = pool[i];
      if (!this.facts.includes(keep))
        continue;
      if (keep.tags.length > 0)
        continue;
      for (let j = i + 1; j < pool.length; j += 1) {
        const drop = pool[j];
        if (drop.tags.length > 0)
          continue;
        if (!this.facts.includes(drop))
          continue;
        if (keep.category !== drop.category)
          continue;
        if ((keep.workspaceId ?? DEFAULT_WORKSPACE_ID) !== (drop.workspaceId ?? DEFAULT_WORKSPACE_ID))
          continue;
        if (jaccardCJK(keep.content, drop.content) < 0.9)
          continue;
        keep.mergeTrail.push({ mergedAt: nowMs2, reason: "\u5DE9\u56FA\uFF1A\u8FD1\u4F3C\u91CD\u590D\u5408\u5E76" });
        if (drop.content.length > keep.content.length)
          keep.content = drop.content;
        keep.repeated += drop.repeated + 1;
        keep.lastAccessed = Math.max(keep.lastAccessed, drop.lastAccessed);
        keep.confidence = Math.max(keep.confidence, drop.confidence);
        this.facts = this.facts.filter((f) => f.id !== drop.id);
        merged += 1;
      }
    }
    const archived = [];
    const staleCutoff = nowMs2 - maxAgeDays * 864e5;
    const survivors = [];
    for (const fact of this.facts) {
      const scoped = inScope(fact);
      const stale = scoped && fact.lastAccessed < staleCutoff && fact.accessCount === 0 && fact.repeated === 0 && effectiveValue(fact, nowMs2) < minValue;
      if (!stale) {
        survivors.push(fact);
        continue;
      }
      fact.status = `archived:stale`;
      fact.archivedAt = nowMs2;
      fact.archivedReason = `\u957F\u671F\u672A\u7528\uFF08>${maxAgeDays} \u5929\uFF09\u4E14\u4EF7\u503C\u4F4E\u4E8E ${minValue}`;
      this.archived.push(fact);
      archived.push(fact.id);
    }
    this.facts = survivors;
    this.trimArchived();
    return { merged, archived, scanned };
  }
  /** 使用事件快照（图谱/诊断用）。 */
  usageSnapshot() {
    const out = {};
    for (const [key, events] of Object.entries(this.usage))
      out[key] = [...events];
    return out;
  }
  /**
   * 失真层降级（E-M1）：长期未被使用的 episode 压成 ghost——
   * 只留一句话 + 关键词，不物理删除；提及后可重新升回游离层。
   */
  demoteGhosts(nowMs2 = this.now(), idleDays = GHOST_IDLE_DAYS) {
    const cutoff = nowMs2 - idleDays * 864e5;
    const demoted = [];
    for (const fact of this.facts) {
      if (fact.category !== "episode")
        continue;
      if (fact.status !== "active" || fact.invalidatedAt)
        continue;
      if (fact.lastAccessed >= cutoff)
        continue;
      fact.category = "ghost";
      fact.content = fact.content.slice(0, GHOST_MAX_CHARS);
      fact.importance = Math.min(5, fact.importance);
      fact.tags = [.../* @__PURE__ */ new Set([...fact.tags, "ghost"])];
      fact.layer = "working";
      demoted.push(fact.id);
    }
    return demoted;
  }
  /**
   * 访问信号（D3）：只有「真正的检索命中」才计数。
   * 为什么不由 recallPrompt/注入路径调用：注入是渲染，不是使用；若按注入计数，
   * 排名外的沉睡记忆永远追不上（slime 的「富者愈富」bug，见 slime-memory-review.md §3.2）。
   */
  touch(ids) {
    if (ids.length === 0)
      return 0;
    const nowMs2 = this.now();
    const wanted = new Set(ids);
    let touched = 0;
    for (const fact of this.facts) {
      if (!wanted.has(fact.id))
        continue;
      if (fact.status !== "active" || fact.invalidatedAt)
        continue;
      fact.accessCount += 1;
      fact.lastAccessed = nowMs2;
      fact.confidence = Math.min(1, fact.confidence + 0.02);
      this.recordUsage(`fact:${fact.id}`, "search", nowMs2);
      touched += 1;
    }
    return touched;
  }
  /** 手动新增（UI「新增记忆」入口）。 */
  add(input) {
    const result = this.write([{ ...input, source: input.source ?? "manual" }]);
    if (result.added[0])
      return result.added[0];
    if (result.merged[0]) {
      const kept = this.get(result.merged[0].into);
      if (kept)
        return kept;
    }
    if (result.deduped[0]) {
      const hit2 = this.get(result.deduped[0].id);
      if (hit2)
        return hit2;
    }
    throw new Error("\u8BB0\u5FC6\u5199\u5165\u672A\u4EA7\u751F\u4EFB\u4F55\u6761\u76EE\uFF08\u5185\u5BB9\u4E3A\u7A7A\u6216\u88AB\u6CBB\u7406\u89C4\u5219\u4E22\u5F03\uFF09");
  }
  update(id, patch) {
    const fact = this.facts.find((f) => f.id === id);
    if (!fact)
      return null;
    if (patch.content !== void 0)
      fact.content = patch.content.trim().slice(0, 5e3);
    if (patch.category !== void 0)
      fact.category = patch.category;
    if (patch.tags !== void 0)
      fact.tags = patch.tags;
    if (patch.importance !== void 0)
      fact.importance = Math.max(1, Math.min(10, patch.importance));
    fact.lastAccessed = this.now();
    return fact;
  }
  /**
   * 回顾合并：把同一事实的多个条目合并到一条。
   * 选「保留者」：重要度 → 访问次数 → 时间新；其余条目标记失效并指向保留者（不物理删除，可追溯/可恢复）。
   * 只做信息并集（tags/links/重要度/合并历史），不改正文——正文改写属于人工或后续切片。
   */
  mergeGroup(ids, reason, nowMs2 = this.now()) {
    const unique = [...new Set(ids)];
    if (unique.length < 2)
      return null;
    const all = [...this.facts, ...this.archived];
    const members = unique.map((id) => all.find((fact) => fact.id === id)).filter((fact) => Boolean(fact));
    if (members.length < 2)
      return null;
    const keep = members.slice().sort((a, b) => b.importance - a.importance || b.accessCount - a.accessCount || b.timestamp - a.timestamp)[0];
    const merged = [];
    for (const fact of members) {
      if (fact.id === keep.id)
        continue;
      keep.tags = [.../* @__PURE__ */ new Set([...keep.tags, ...fact.tags])];
      keep.links = [.../* @__PURE__ */ new Set([...keep.links, ...fact.links])].filter((id) => id !== keep.id);
      keep.importance = Math.max(keep.importance, fact.importance);
      keep.repeated += fact.repeated;
      keep.confidence = Math.max(keep.confidence, fact.confidence);
      keep.mergeTrail = [...keep.mergeTrail, ...fact.mergeTrail, { mergedAt: nowMs2, reason }];
      fact.invalidatedAt = nowMs2;
      fact.supersededBy = keep.id;
      fact.status = `merged:${fact.category}`;
      merged.push(fact.id);
    }
    return { kept: keep.id, merged };
  }
  /** 外部删除同步（活跃或归档都移除）；不清理 links，悬空链接交由建链规则处理。 */
  removeAnywhere(id) {
    const before = this.facts.length + this.archived.length;
    this.facts = this.facts.filter((f) => f.id !== id);
    this.archived = this.archived.filter((f) => f.id !== id);
    return this.facts.length + this.archived.length < before;
  }
  remove(id) {
    const before = this.facts.length;
    this.facts = this.facts.filter((f) => f.id !== id);
    for (const fact of this.facts) {
      fact.links = fact.links.filter((l) => l !== id);
      fact.backlinks = fact.backlinks.filter((l) => l !== id);
    }
    return this.facts.length !== before;
  }
  clear() {
    this.facts = [];
    this.archived = [];
    this.usage = {};
    this.seq = 0;
  }
  get(id) {
    return this.facts.find((f) => f.id === id) ?? this.archived.find((f) => f.id === id) ?? null;
  }
  list(opts = {}) {
    const nowMs2 = this.now();
    const raw = opts.includeArchived ? [...this.facts, ...this.archived] : [...this.facts];
    const filtered = opts.includeInvalidated ? raw : raw.filter((f) => !f.invalidatedAt);
    const base = opts.workspaceId ? filtered.filter((f) => (f.workspaceId ?? DEFAULT_WORKSPACE_ID) === opts.workspaceId) : filtered;
    const sortBy = opts.sortBy ?? "updated";
    return base.sort((a, b) => {
      if (sortBy === "importance")
        return b.importance - a.importance;
      if (sortBy === "value")
        return effectiveValue(b, nowMs2) - effectiveValue(a, nowMs2);
      return b.lastAccessed - a.lastAccessed;
    });
  }
  /**
   * 召回：先用「召回门控」决定要不要检索（廉价字符串信号，见 recallGate），
   * 命中后交给 rankMemory 排序取前 N 条。
   * 缺省 mode=similarity：公式与旧实现逐项一致（effectiveValue × (0.2 + jaccard) + tag 加分，阈值 0.02），
   * 保证零回归；hybrid / distance 由调用方显式传入（见 docs/规划/记忆召回-原点图与混合检索方案.md）。
   * 为什么不由调用方传入全量：记忆会增长，检索必须自带预算。
   */
  recall(query, limit = 6, opts = {}) {
    return this.recallDetailed(query, limit, opts).map(({ fact, score }) => ({ fact, score }));
  }
  /** 召回（含命中理由）：UI 诊断/「为什么召回这条」用；recall/recallPrompt 共用同一套排序。 */
  recallDetailed(query, limit = 6, opts = {}) {
    const nowMs2 = this.now();
    const pool = (opts.workspaceId ? this.facts.filter((f) => (f.workspaceId ?? DEFAULT_WORKSPACE_ID) === opts.workspaceId) : this.facts).filter((f) => f.status === "active" && !f.invalidatedAt);
    const byId = /* @__PURE__ */ new Map();
    const candidates = [];
    for (const fact of pool) {
      const similarity = jaccardCJK(query, fact.content);
      const tagHit = fact.tags.some((tag) => query.includes(tag));
      if (!tagHit && sharedBigrams(query, fact.content) === 0)
        continue;
      const extra = opts.ranking?.signal?.(fact);
      byId.set(fact.id, fact);
      candidates.push({
        id: fact.id,
        similarity,
        value: effectiveValue(fact, nowMs2),
        tagHit,
        exact: extra?.exact ?? tagHit,
        activation: extra?.activation,
        graph: extra?.graph,
        band: extra?.band
      });
    }
    return rankMemory(candidates, { mode: opts.ranking?.mode, limit }).map((hit2) => ({
      fact: byId.get(hit2.id),
      score: hit2.score,
      reasons: hit2.reasons
    }));
  }
  /** 召回结果格式化为提示词片段（空 = 不注入）。 */
  recallPrompt(query, limit = 6, opts = {}) {
    return this.recallPromptWithHits(query, limit, opts).text;
  }
  /** 同 recallPrompt，但同时返回命中条目与理由（壳层缓存给 UI 诊断用）。 */
  recallPromptWithHits(query, limit = 6, opts = {}) {
    const hits = this.recallDetailed(query, limit, opts);
    if (hits.length === 0)
      return { text: "", hits };
    const lines = hits.map(({ fact }) => {
      const day = new Date(fact.timestamp).toISOString().slice(0, 10);
      const source = fact.provenance?.sessionId ? "\u4F1A\u8BDD" : fact.provenance?.trust === "web" ? "\u7F51\u9875" : "\u8BB0\u5F55";
      return `- [${fact.category}] ${day} \xB7 ${source} \xB7 ${fact.content}`;
    });
    const scope = opts.workspaceId ? "\u672C\u5DE5\u4F5C\u533A" : "\u8FC7\u5F80\u4F1A\u8BDD";
    return {
      text: `\u4EE5\u4E0B\u662F${scope}\u7684\u957F\u671F\u8BB0\u5FC6\uFF08\u5171 ${hits.length} \u6761\uFF0C\u53EF\u80FD\u8FC7\u65F6\uFF0C\u6309\u9700\u4F7F\u7528\uFF09\uFF1A
${lines.join("\n")}`,
      hits
    };
  }
  stats(workspaceId) {
    const inScope = (fact) => !workspaceId || (fact.workspaceId ?? DEFAULT_WORKSPACE_ID) === workspaceId;
    const all = this.facts.filter(inScope);
    const archived = this.archived.filter(inScope);
    const byCategory = {};
    for (const fact of all)
      byCategory[fact.category] = (byCategory[fact.category] ?? 0) + 1;
    const byWorkspace = {};
    for (const fact of this.facts) {
      const ws = fact.workspaceId ?? DEFAULT_WORKSPACE_ID;
      byWorkspace[ws] = (byWorkspace[ws] ?? 0) + 1;
    }
    return {
      total: all.length + archived.length,
      active: all.length,
      archived: archived.length,
      links: all.reduce((sum, f) => sum + f.links.length, 0),
      totalAccess: all.reduce((sum, f) => sum + f.accessCount, 0),
      byCategory,
      crossAgentLinks: all.reduce((sum, f) => sum + (f.crossAgentLinks?.length ?? 0), 0),
      byWorkspace,
      invalidated: this.facts.filter((f) => f.invalidatedAt || f.status !== "active").length
    };
  }
};

// packages/contracts/dist/src/extension.js
var EXTENSION_LEGACY_API_VERSION = "1.0.0";
var EXTENSION_TOOL_PERMISSION_KEYS = ["read", "write", "terminal", "network"];
var EXTENSION_PERMISSION_KEYS = [...EXTENSION_TOOL_PERMISSION_KEYS, "events"];
var EXTENSION_EVENT_NAMES = ["turn.start", "turn.end", "tool.before", "tool.after"];
var SEMVER_RE = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
var SemverStringSchema = z.string().min(1).max(80).regex(SEMVER_RE, "\u5FC5\u987B\u662F SemVer\uFF08\u5982 1.2.3 / 1.2.3-beta.1\uFF09");
var VersionRangeSchema = z.string().min(1).max(120).regex(/^[\w\s.^~<>=|*xX+-]+$/, "\u7248\u672C\u8303\u56F4\u542B\u975E\u6CD5\u5B57\u7B26");
var ExtensionIdSchema2 = z.string().min(1).max(120).regex(/^[a-z0-9][a-z0-9._-]*$/i, "id \u4EC5\u5141\u8BB8\u5B57\u6BCD\u6570\u5B57 . _ -");
var ExtensionCommandSchema = z.object({
  id: z.string().min(1).max(80).regex(/^[a-z0-9][a-z0-9._-]*$/i, "command id \u4EC5\u5141\u8BB8\u5B57\u6BCD\u6570\u5B57 . _ -"),
  title: z.string().min(1).max(160),
  description: z.string().max(400).optional(),
  /** 选中命令后填入 Composer 的提示词模板。 */
  prompt: z.string().min(1).max(8e3)
});
var ExtensionPanelSchema = z.object({
  id: z.string().min(1).max(80).regex(/^[a-z0-9][a-z0-9._-]*$/i, "panel id \u4EC5\u5141\u8BB8\u5B57\u6BCD\u6570\u5B57 . _ -"),
  title: z.string().min(1).max(160),
  description: z.string().max(2e3).optional(),
  items: z.array(z.object({ label: z.string().min(1).max(120), value: z.string().max(2e3) })).max(20).optional()
});
var ExtensionHookSchema = z.object({
  event: z.literal("turn.start"),
  prompt: z.string().min(1).max(4e3)
});
var EXTENSION_THEME_TOKENS = [
  "ls-bg",
  "ls-surface",
  "ls-surface-raised",
  "ls-surface-hover",
  "ls-border",
  "ls-border-strong",
  "ls-text",
  "ls-text-muted",
  "ls-text-faint",
  "ls-accent",
  "ls-accent-hover",
  "ls-danger",
  "ls-teal"
];
var ThemeColorSchema = z.string().max(80).regex(/^(#[0-9a-fA-F]{3,8}|rgba?\([0-9.,%\s]+\)|hsla?\([0-9.,%\s]+\))$/, "\u4E3B\u9898\u989C\u8272\u53EA\u5141\u8BB8 hex / rgb() / hsl()");
var ExtensionLoopSchema = z.object({
  id: z.string().min(1).max(80).regex(/^[a-z0-9][a-z0-9._-]*$/i, "loop id \u4EC5\u5141\u8BB8\u5B57\u6BCD\u6570\u5B57 . _ -"),
  name: z.string().min(1).max(160),
  description: z.string().max(400).optional(),
  /** 追加为本 loop 运行时的额外用户消息（不动 stable 系统提示）。 */
  systemPromptAppend: z.string().max(4e3).optional(),
  /** 只能收紧内置预算（applyDeclarativeLoop 内与硬上限取 min）。 */
  maxRounds: z.number().int().min(1).max(200).optional(),
  maxToolCalls: z.number().int().min(1).max(500).optional(),
  allowedTools: z.array(z.string().min(1).max(80)).max(80).optional()
});
var ExtensionThemeSchema = z.object({
  id: z.string().min(1).max(80).regex(/^[a-z0-9][a-z0-9._-]*$/i, "theme id \u4EC5\u5141\u8BB8\u5B57\u6BCD\u6570\u5B57 . _ -"),
  name: z.string().min(1).max(160),
  description: z.string().max(400).optional(),
  tokens: z.record(z.enum(EXTENSION_THEME_TOKENS), ThemeColorSchema).refine((tokens) => Object.keys(tokens).length > 0, "\u4E3B\u9898\u81F3\u5C11\u8981\u8986\u76D6\u4E00\u4E2A token")
});
var ExtensionRelativePathSchema = z.string().min(1).max(300).refine((value) => !value.startsWith("/") && !value.startsWith("\\") && !/^[a-zA-Z]:/.test(value) && !value.split(/[\\/]/).includes("..") && !value.includes("\0"), "\u5FC5\u987B\u662F\u6269\u5C55\u76EE\u5F55\u5185\u7684\u76F8\u5BF9\u8DEF\u5F84\uFF08\u4E0D\u5141\u8BB8\u7EDD\u5BF9\u8DEF\u5F84 / .. \u7A7F\u8D8A\uFF09");
var ExtensionViewSchema = z.object({
  id: z.string().min(1).max(80).regex(/^[a-z0-9][a-z0-9._-]*$/i, "view id \u4EC5\u5141\u8BB8\u5B57\u6BCD\u6570\u5B57 . _ -"),
  title: z.string().min(1).max(160),
  description: z.string().max(400).optional(),
  /** 相对扩展目录的 HTML 入口。 */
  entry: ExtensionRelativePathSchema,
  /** 期望高度（px）；UI 可在运行时按视图消息调整。 */
  height: z.number().int().min(200).max(1200).optional()
});
var ExtensionSignatureSchema = z.object({
  algorithm: z.literal("ed25519"),
  publicKey: z.string().min(40).max(2e3).regex(/^[A-Za-z0-9+/=]+$/, "publicKey \u5FC5\u987B\u662F base64"),
  value: z.string().min(40).max(2e3).regex(/^[A-Za-z0-9+/=]+$/, "signature \u5FC5\u987B\u662F base64"),
  signedAt: z.number().int().nonnegative().optional()
});
var ExtensionContributionsSchema = z.object({
  commands: z.array(ExtensionCommandSchema).max(32).optional(),
  /** 启用后注入 Agent volatile 段的系统指令（不是工具，不执行代码）。 */
  instructions: z.string().max(4e3).optional(),
  /** 设置页只读面板（纯文本/键值）。 */
  ui: z.array(ExtensionPanelSchema).max(8).optional(),
  /** 每轮会话开始注入的声明式提示（不是回调，不执行代码）。 */
  hooks: z.array(ExtensionHookSchema).max(8).optional(),
  /** 可插拔 loop（L2 声明式）：注册进 LoopRegistry，与内置同样受静态校验与回退约束。 */
  loops: z.array(ExtensionLoopSchema).max(8).optional(),
  /** 主题（只覆盖白名单 CSS 变量）。 */
  themes: z.array(ExtensionThemeSchema).max(8).optional(),
  /** 富 UI 视图（沙箱 iframe + 自定义协议，不接触主界面 DOM）。 */
  views: z.array(ExtensionViewSchema).max(8).optional()
});
var ExtensionManifestSchema = z.object({
  id: ExtensionIdSchema2,
  name: z.string().min(1).max(200),
  /** SemVer 必填：市场更新/回滚/依赖解析都依赖可比版本。 */
  version: SemverStringSchema,
  /** 扩展编写所依据的宿主 API 版本；缺省按 1.0.0（兼容历史工具桥扩展）。 */
  apiVersion: SemverStringSchema.default(EXTENSION_LEGACY_API_VERSION),
  /** 对宿主应用版本的范围约束；缺省不限制（兼容性检查会给出 unpinned 警告）。 */
  engines: z.object({
    loopsoar: VersionRangeSchema
  }).optional(),
  description: z.string().max(4e3).optional(),
  author: z.string().max(200).optional(),
  /** 发布者 id：用于市场展示与信任归组（不是身份认证，认证靠签名公钥）。 */
  publisher: ExtensionIdSchema2.optional(),
  license: z.string().max(80).optional(),
  homepage: z.string().max(500).optional(),
  repository: z.string().max(500).optional(),
  /** 入口文件（相对扩展目录）；纯声明式扩展可省略。 */
  main: ExtensionRelativePathSchema.optional(),
  /**
   * 扩展可用的权限上限。未声明 = 扩展工具/事件全部拒绝（fail-closed）。
   * events 只放行事件订阅；工具仍走各自的 permissions 交集。
   */
  permissions: z.array(z.enum(EXTENSION_PERMISSION_KEYS)).max(5).optional(),
  /**
   * OS 级隔离：设为 "node" 时 worker 用 Node permission model 启动，
   * 只读扩展目录与 worker 目录，写权限仅限扩展目录，子进程按 terminal 授权；
   * "strict" 进一步去掉 write/child/addons。默认 "none" 保持旧扩展兼容。
   */
  isolation: z.enum(["none", "node", "strict"]).optional(),
  /** 代码级事件订阅声明：只有在此声明的扩展才允许 api.on(event)。 */
  events: z.array(z.enum(EXTENSION_EVENT_NAMES)).max(8).optional(),
  /**
   * 包内容摘要（`sha256-<base64>`）：覆盖除 manifest 自身外的全部文件。
   * 有签名的包必须带 integrity；安装器会重新计算并比对。
   */
  integrity: z.string().max(200).regex(/^sha256-[A-Za-z0-9+/=]{40,}$/, "integrity \u5FC5\u987B\u662F sha256-<base64>").optional(),
  /** Ed25519 签名；签名对象是「去掉 signature 字段的规范化清单」。 */
  signature: ExtensionSignatureSchema.optional(),
  /**
   * 插件依赖：扩展 id → SemVer 范围。依赖必须已安装且启用；禁用会被依赖图拒绝，
   * 禁用被依赖方会级联禁用依赖者（可见上报，不静默）。
   */
  dependencies: z.record(ExtensionIdSchema2, VersionRangeSchema).optional(),
  /** 声明式贡献点。 */
  contributes: ExtensionContributionsSchema.optional(),
  keywords: z.array(z.string().max(80)).max(50).optional()
});

// packages/core/dist/skill.js
var SKILL_MAX_BYTES = 2 * 1024 * 1024;
var SKILL_DESCRIPTION_LIMIT = 120;
var SkillFrontmatterSchema = z.object({
  name: z.string().min(1).max(120),
  description: z.string().min(1).max(500),
  whenToUse: z.string().max(500).optional(),
  version: z.string().max(40).optional(),
  tags: z.array(z.string().max(40)).max(20).optional(),
  /** 技能声明的工具白名单（Claude/Hermes 的 allowed-tools）；当前用于展示与审阅，不强制收窄。 */
  allowedTools: z.array(z.string().max(120)).max(50).optional()
});
function extractSkillDescription(body) {
  const cleaned = body.replace(/^\uFEFF/, "");
  const section = /^##\s*功能\s*\n+([\s\S]*?)(?=\n##|(?![\s\S]))/m.exec(cleaned);
  const raw = section ? section[1] : (() => {
    const heading = /^#\s+(.+?)(?:\n|$)/m.exec(cleaned);
    if (heading)
      return heading[1];
    const para = cleaned.split(/\n\s*\n/).find((p) => p.trim());
    return para ?? cleaned;
  })();
  const stripped = raw.replace(/\*\*(.*?)\*\*/g, "$1").replace(/`(.*?)`/g, "$1").replace(/\[(.*?)\]\(.*?\)/g, "$1").replace(/\s+/g, " ").trim();
  return (stripped || "\u672A\u63D0\u4F9B\u63CF\u8FF0").slice(0, SKILL_DESCRIPTION_LIMIT);
}
function parseSkillMarkdown(raw, fallbackName = "skill") {
  const warnings = [];
  const text = raw.replace(/^\uFEFF/, "");
  if (!text.trim())
    throw new Error("SKILL.md \u4E3A\u7A7A");
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  const body = (match ? text.slice(match[0].length) : text).trim();
  let meta = {};
  if (match) {
    try {
      meta = parseFrontmatter(match[1]);
    } catch (err) {
      warnings.push(`frontmatter \u89E3\u6790\u5931\u8D25\uFF08\u5DF2\u5FFD\u7565\uFF09\uFF1A${err instanceof Error ? err.message : String(err)}`);
    }
  } else {
    warnings.push("\u7F3A\u5C11 frontmatter\uFF08\u5DF2\u6309\u76EE\u5F55\u540D\u4E0E\u6B63\u6587\u63D0\u53D6\u63CF\u8FF0\uFF09");
  }
  const name = typeof meta.name === "string" && meta.name.trim() ? String(meta.name).trim() : fallbackName;
  if (!meta.name)
    warnings.push("\u7F3A\u5C11 name\uFF08\u5DF2\u4F7F\u7528\u76EE\u5F55\u540D\uFF09");
  const description = typeof meta.description === "string" && meta.description.trim() ? String(meta.description).trim() : extractSkillDescription(body);
  if (!meta.description)
    warnings.push("\u7F3A\u5C11 description\uFF08\u5DF2\u4ECE\u6B63\u6587\u63D0\u53D6\uFF09");
  const rawAllowed = meta["allowed-tools"] ?? meta.allowedTools;
  const allowedTools = Array.isArray(rawAllowed) ? rawAllowed.map((item) => String(item).trim()).filter(Boolean).slice(0, 50) : typeof rawAllowed === "string" && rawAllowed.trim() ? rawAllowed.replace(/^\[|\]$/g, "").split(/[,\s]+/).map((item) => item.trim().replace(/^["']|["']$/g, "")).filter(Boolean).slice(0, 50) : void 0;
  const frontmatter = {
    name: name.slice(0, 120),
    description: description.slice(0, 500),
    whenToUse: typeof meta.whenToUse === "string" ? meta.whenToUse.slice(0, 500) : void 0,
    version: typeof meta.version === "string" ? meta.version.slice(0, 40) : void 0,
    tags: Array.isArray(meta.tags) ? meta.tags.map((t) => String(t).slice(0, 40)).slice(0, 20) : void 0,
    ...allowedTools && allowedTools.length > 0 ? { allowedTools } : {}
  };
  return { frontmatter, body, warnings };
}
function parseFrontmatter(block2) {
  const meta = {};
  let pendingKey = null;
  let pendingList = [];
  const flush = () => {
    if (pendingKey) {
      meta[pendingKey] = pendingList;
      pendingKey = null;
      pendingList = [];
    }
  };
  for (const line of block2.split(/\r?\n/)) {
    if (!line.trim())
      continue;
    const listItem = /^\s*-\s+(.+)$/.exec(line);
    if (listItem && pendingKey) {
      pendingList.push(listItem[1].trim().replace(/^["']|["']$/g, ""));
      continue;
    }
    flush();
    const kv = /^([A-Za-z][A-Za-z0-9_-]*)\s*:\s*(.*)$/.exec(line);
    if (!kv)
      continue;
    const key = kv[1];
    const value = kv[2].trim();
    if (value === "") {
      pendingKey = key;
      continue;
    }
    if (value.startsWith("[") && value.endsWith("]")) {
      meta[key] = value.slice(1, -1).split(",").map((x) => x.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
    } else {
      meta[key] = value.replace(/^["']|["']$/g, "");
    }
  }
  flush();
  return meta;
}

// packages/core/dist/mcp.js
var McpTransportSchema = z.enum(["stdio", "http"]);

// packages/core/dist/engine/events.js
var DEFAULT_EVENT_LOG_CAPACITY = 5e3;
var EventLog = class {
  events = [];
  listeners = /* @__PURE__ */ new Set();
  nextSeq = 1;
  capacity;
  now;
  constructor(opts = {}) {
    this.capacity = Math.max(1, Math.floor(opts.capacity ?? DEFAULT_EVENT_LOG_CAPACITY));
    this.now = opts.now ?? (() => Date.now());
  }
  /** 追加一条事件并同步通知订阅者（同步通知 = 顺序有保证，订阅者不得做长耗时工作）。 */
  append(type, sessionId, data, meta = {}) {
    const event = {
      seq: this.nextSeq++,
      type,
      sessionId,
      ts: this.now(),
      data,
      ...meta.turn !== void 0 ? { turn: meta.turn } : {},
      ...meta.step !== void 0 ? { step: meta.step } : {}
    };
    this.events.push(event);
    if (this.events.length > this.capacity) {
      this.events.splice(0, this.events.length - this.capacity);
    }
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch {
      }
    }
    return event;
  }
  /** 读取 seq > cursor 的事件（可按会话过滤）。cursor 传上次收到的 seq。 */
  since(cursor = 0, sessionId) {
    const from = Math.max(0, Math.floor(cursor));
    const start = this.lowerBound(from + 1);
    const out = [];
    for (let i = start; i < this.events.length; i++) {
      const event = this.events[i];
      if (!event)
        continue;
      if (sessionId && event.sessionId !== sessionId)
        continue;
      out.push(event);
    }
    return out;
  }
  /**
   * 订阅：先补发 cursor 之后的历史，再接实时流（同一 seq 不会重复投递）。
   * 返回取消函数。cursor 早于日志保留范围时先用 gapFor 判断是否需要整表重拉。
   */
  subscribe(listener, opts = {}) {
    let delivered = Math.max(0, Math.floor(opts.cursor ?? 0));
    for (const event of this.since(delivered, opts.sessionId)) {
      delivered = event.seq;
      listener(event);
    }
    const wrapped = (event) => {
      if (opts.sessionId && event.sessionId !== opts.sessionId)
        return;
      if (event.seq <= delivered)
        return;
      delivered = event.seq;
      listener(event);
    };
    this.listeners.add(wrapped);
    return () => {
      this.listeners.delete(wrapped);
    };
  }
  /** 当前保留窗口的第一条 seq（0 = 还没有任何事件）。 */
  retainedFrom() {
    return this.events[0]?.seq ?? 0;
  }
  /** cursor 之后的历史是否已被容量裁掉（true = 必须整表重拉，不能只续读）。 */
  gapFor(cursor) {
    const from = this.retainedFrom();
    if (from === 0)
      return false;
    return Math.max(0, Math.floor(cursor)) < from - 1;
  }
  lastSeq() {
    return this.nextSeq - 1;
  }
  size() {
    return this.events.length;
  }
  /** 只读快照（调试/落盘用）。 */
  all() {
    return this.events;
  }
  /** 宿主落盘轮换后可清空（seq 不回退，保持全局单调）。 */
  clear() {
    this.events = [];
  }
  lowerBound(seq) {
    let lo = 0;
    let hi = this.events.length;
    while (lo < hi) {
      const mid = lo + hi >> 1;
      const value = this.events[mid]?.seq ?? Number.MAX_SAFE_INTEGER;
      if (value < seq)
        lo = mid + 1;
      else
        hi = mid;
    }
    return lo;
  }
};
function asRecord(value) {
  return typeof value === "object" && value !== null ? value : {};
}
function textOf2(value, key = "text") {
  const raw = asRecord(value)[key];
  return typeof raw === "string" ? raw : "";
}
function projectSession(events) {
  const projection = {
    sessionId: "",
    status: "idle",
    turn: 0,
    step: 0,
    finalText: "",
    reasoning: "",
    tools: [],
    progress: [],
    context: null,
    usage: null,
    lastSeq: 0
  };
  const tools = /* @__PURE__ */ new Map();
  for (const event of events) {
    projection.sessionId = event.sessionId;
    projection.lastSeq = Math.max(projection.lastSeq, event.seq);
    if (event.turn !== void 0)
      projection.turn = Math.max(projection.turn, event.turn);
    if (event.step !== void 0)
      projection.step = Math.max(projection.step, event.step);
    switch (event.type) {
      case "turn/start": {
        projection.status = "running";
        projection.finalText = "";
        projection.reasoning = "";
        projection.tools = [];
        tools.clear();
        projection.progress = [];
        projection.usage = null;
        break;
      }
      case "assistant/delta":
        projection.finalText += textOf2(event.data);
        break;
      case "assistant/reasoning":
        projection.reasoning += textOf2(event.data);
        break;
      case "tool/call": {
        const data = asRecord(event.data);
        const toolCallId = typeof data.toolCallId === "string" ? data.toolCallId : `tool-${event.seq}`;
        const view = {
          toolCallId,
          toolName: typeof data.toolName === "string" ? data.toolName : "unknown",
          args: data.args,
          status: "running",
          startedAt: event.ts
        };
        tools.set(toolCallId, view);
        projection.tools = [...tools.values()];
        break;
      }
      case "tool/result": {
        const data = asRecord(event.data);
        const toolCallId = typeof data.toolCallId === "string" ? data.toolCallId : "";
        const result = asRecord(data.result);
        const view = tools.get(toolCallId);
        if (view) {
          view.status = result.ok === false ? "failed" : "ok";
          if (typeof result.content === "string")
            view.content = result.content;
          if (typeof result.error === "string")
            view.error = result.error;
          view.endedAt = event.ts;
          projection.tools = [...tools.values()];
        }
        break;
      }
      case "progress": {
        const data = asRecord(event.data);
        const note = typeof data.note === "string" ? data.note : "";
        if (note) {
          projection.progress.push(note);
          if (projection.progress.length > 20)
            projection.progress.splice(0, projection.progress.length - 20);
        }
        const context = asRecord(data.context);
        if (typeof context.used === "number" && typeof context.cap === "number" && typeof context.pct === "number") {
          projection.context = { used: context.used, cap: context.cap, pct: context.pct };
        }
        break;
      }
      case "turn/end": {
        const data = asRecord(event.data);
        const status = data.status;
        projection.status = status === "done" || status === "budget" || status === "aborted" || status === "silent" || status === "no-progress" || status === "error" ? status : "error";
        if (typeof data.finalText === "string" && data.finalText)
          projection.finalText = data.finalText;
        const usage = asRecord(data.usage);
        if (typeof usage.rounds === "number") {
          projection.usage = {
            rounds: usage.rounds,
            toolCalls: typeof usage.toolCalls === "number" ? usage.toolCalls : 0,
            totalTokens: typeof usage.totalTokens === "number" ? usage.totalTokens : 0,
            wallClockMs: typeof usage.wallClockMs === "number" ? usage.wallClockMs : 0,
            ...typeof usage.inputTokens === "number" ? { inputTokens: usage.inputTokens } : {},
            ...typeof usage.outputTokens === "number" ? { outputTokens: usage.outputTokens } : {}
          };
        }
        break;
      }
      case "error":
        projection.status = "error";
        break;
      default:
        break;
    }
  }
  return projection;
}

// packages/core/dist/engine/session.js
var KernelInbox = class {
  now;
  nextStepQueue = [];
  nextTurnQueue = [];
  seq = 0;
  constructor(now = () => Date.now()) {
    this.now = now;
  }
  followup(text, meta = {}) {
    return this.enqueue(text, "next-turn", true, meta);
  }
  steer(text, meta = {}) {
    return this.enqueue(text, "next-step", true, meta);
  }
  inject(text, meta = {}) {
    return this.enqueue(text, "next-step", false, meta);
  }
  /** 取走「下一个 step 可见」的消息（按入队顺序）。 */
  claimNextStep() {
    const out = this.nextStepQueue;
    this.nextStepQueue = [];
    return out;
  }
  /** 取走「下一个 turn 才可见」的消息。 */
  claimNextTurn() {
    const out = this.nextTurnQueue;
    this.nextTurnQueue = [];
    return out;
  }
  pending() {
    return { nextStep: [...this.nextStepQueue], nextTurn: [...this.nextTurnQueue] };
  }
  size() {
    return this.nextStepQueue.length + this.nextTurnQueue.length;
  }
  /** 用户点「停止」：清空全部待处理（与 dsh cancel 的 keepInbox=false 一致）。 */
  clear() {
    this.nextStepQueue = [];
    this.nextTurnQueue = [];
  }
  enqueue(text, delivery, wake, meta) {
    const message = {
      id: `inbox-${++this.seq}-${this.now()}`,
      text,
      delivery,
      wake,
      createdAt: this.now(),
      ...meta.kind ? { kind: meta.kind } : {},
      ...meta.fromName ? { fromName: meta.fromName } : {}
    };
    if (delivery === "next-turn")
      this.nextTurnQueue.push(message);
    else
      this.nextStepQueue.push(message);
    return message;
  }
};
var KernelSession = class {
  sessionId;
  log;
  inbox;
  now;
  turn = 0;
  step = 0;
  constructor(opts) {
    this.sessionId = opts.sessionId;
    this.log = opts.log ?? new EventLog();
    this.now = opts.now ?? (() => Date.now());
    this.inbox = new KernelInbox(this.now);
    this.syncCounters(opts.restoreEvents ?? []);
    this.syncCounters(this.log.since(0, this.sessionId));
  }
  /** 开启一轮：清空上一轮的工具与正文视图（投影按 turn/start 重置）。 */
  startTurn(userText, mode) {
    this.syncCounters(this.log.since(0, this.sessionId));
    this.turn += 1;
    this.step = 0;
    return this.log.append("turn/start", this.sessionId, { userText, ...mode ? { mode } : {} }, { turn: this.turn });
  }
  /** 开启一个 step（一次模型请求 + 它调用的工具）。 */
  startStep() {
    this.step += 1;
    return this.log.append("step/start", this.sessionId, { turn: this.turn, step: this.step }, {
      turn: this.turn,
      step: this.step
    });
  }
  delta(text) {
    return this.log.append("assistant/delta", this.sessionId, { text }, this.meta());
  }
  reasoning(text) {
    return this.log.append("assistant/reasoning", this.sessionId, { text }, this.meta());
  }
  toolCall(toolCallId, toolName, args) {
    return this.log.append("tool/call", this.sessionId, { toolCallId, toolName, args }, this.meta());
  }
  toolResult(toolCallId, toolName, result, args) {
    return this.log.append("tool/result", this.sessionId, { toolCallId, toolName, args, result }, this.meta());
  }
  /** 运行中插入的引导：先记账，UI 才知道「这条插话是什么时候进来的」。 */
  steer(text, meta = {}) {
    return this.log.append("steer", this.sessionId, { text, ...meta }, this.meta());
  }
  compactionStart(beforeChars, afterChars) {
    return this.log.append("compaction/start", this.sessionId, { beforeChars, afterChars }, this.meta());
  }
  compactionEnd(summary, dropped) {
    return this.log.append("compaction/end", this.sessionId, { summary, dropped }, this.meta());
  }
  progress(note, extra = {}) {
    return this.log.append("progress", this.sessionId, { note, ...extra }, this.meta());
  }
  error(message) {
    return this.log.append("error", this.sessionId, { message }, this.meta());
  }
  endTurn(status, reason, finalText, usage) {
    return this.log.append("turn/end", this.sessionId, { status, reason, finalText, usage }, { turn: this.turn });
  }
  /** 当前投影（= 重放本会话全部事件）。 */
  projection() {
    return projectSession(this.log.since(0, this.sessionId));
  }
  currentTurn() {
    return this.turn;
  }
  currentStep() {
    return this.step;
  }
  /**
   * 从事件续 turn/step（只增不减、幂等）：
   *   · turn 取事件里出现过的最大值；
   *   · step 取「最大 turn 内」的最大值（新一轮开始时 step 会归零）。
   * 事件不带 turn/step（如 session/created）时忽略；不要用日志条数推断轮次。
   */
  syncCounters(events) {
    let maxTurn = 0;
    let maxStep = 0;
    for (const event of events) {
      if (event.sessionId !== this.sessionId)
        continue;
      const turn = event.turn ?? 0;
      if (turn > maxTurn) {
        maxTurn = turn;
        maxStep = event.step ?? 0;
      } else if (turn === maxTurn) {
        maxStep = Math.max(maxStep, event.step ?? 0);
      }
    }
    if (maxTurn > this.turn) {
      this.turn = maxTurn;
      this.step = maxStep;
    } else if (maxTurn === this.turn) {
      this.step = Math.max(this.step, maxStep);
    }
  }
  /**
   * 事件归属的轮次/步骤。首次产生内容事件时自动进入 step 1：
   * loop 内部并不逐 step 回调（工具轮与文本轮都在同一轮里），若一律写 step=0，
   * UI 的时间线就永远是"第 0 步"，看起来像没在推进。
   */
  meta() {
    if (this.step === 0)
      this.step = 1;
    return { turn: this.turn, step: this.step };
  }
};
var EngineKernel = class {
  log;
  sessions = /* @__PURE__ */ new Map();
  now;
  constructor(opts = {}) {
    this.log = opts.log ?? new EventLog();
    this.now = opts.now ?? (() => Date.now());
  }
  /**
   * 懒建会话。restoreEvents 只在**首次创建**时生效：journal 快照可能滞后于内存日志，
   * 构造器会把两边都扫一遍（见 KernelSession 构造注释）；缓存命中的会话早已续号完成。
   *
   * 为什么工厂要透传：干净收束（turn/end status=done）的会话重启后不走中断恢复，
   * journal 里的历史不会回流内存 log；宿主（如 mobile-host）把 journal 事件喂进来，
   * 会话才能接着旧轮次续号，而不是从 turn=1 重新开始、时间线出现两个 turn=1。
   */
  session(sessionId, restoreEvents) {
    const existing = this.sessions.get(sessionId);
    if (existing)
      return existing;
    const created = new KernelSession({
      sessionId,
      log: this.log,
      now: this.now,
      ...restoreEvents ? { restoreEvents } : {}
    });
    this.sessions.set(sessionId, created);
    this.log.append("session/created", sessionId, { sessionId });
    return created;
  }
  /** 会话投影（未知会话返回 null，而不是造一个空会话——避免"看起来跑过"的假象）。 */
  view(sessionId) {
    return this.sessions.get(sessionId)?.projection() ?? null;
  }
  list() {
    return [...this.sessions.keys()];
  }
  drop(sessionId) {
    return this.sessions.delete(sessionId);
  }
};

// packages/core/dist/engine/transport.js
var DEFAULT_FLUSH_MS = 16;
var DEFAULT_MAX_BATCH = 64;
function attachTransport(source, transport, opts = {}) {
  const flushMs = Math.max(0, Math.floor(opts.flushMs ?? DEFAULT_FLUSH_MS));
  const maxBatch = Math.max(1, Math.floor(opts.maxBatch ?? DEFAULT_MAX_BATCH));
  const needsResync = source.gapFor(opts.cursor ?? 0);
  let buffer = [];
  let timer = null;
  let closed = false;
  let cursor = Math.max(0, Math.floor(opts.cursor ?? 0));
  const flush = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (buffer.length === 0)
      return;
    const batch = buffer;
    buffer = [];
    try {
      transport.send(batch);
    } catch {
    }
  };
  const push = (event) => {
    if (closed)
      return;
    buffer.push(event);
    cursor = event.seq;
    if (buffer.length >= maxBatch) {
      flush();
      return;
    }
    if (flushMs === 0) {
      flush();
      return;
    }
    if (!timer)
      timer = setTimeout(flush, flushMs);
  };
  const unsubscribe = source.subscribe(push, {
    cursor: opts.cursor ?? 0,
    ...opts.sessionId ? { sessionId: opts.sessionId } : {}
  });
  const offClose = transport.onClose?.(() => {
    closed = true;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    buffer = [];
  });
  return {
    detach: () => {
      closed = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      flush();
      unsubscribe();
      offClose?.();
    },
    needsResync,
    cursor
  };
}

// packages/core/dist/engine/journal.js
function isKernelEvent(value) {
  if (typeof value !== "object" || value === null)
    return false;
  const record = value;
  return typeof record.seq === "number" && Number.isFinite(record.seq) && typeof record.type === "string" && typeof record.sessionId === "string" && typeof record.ts === "number";
}
function serializeEvent(event) {
  return JSON.stringify(event);
}
function readJournal(text) {
  const events = [];
  const corrupt = [];
  const lines = text.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index].trim();
    if (!raw)
      continue;
    const line = index + 1;
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      corrupt.push({ line, error: `JSON \u89E3\u6790\u5931\u8D25\uFF1A${err instanceof Error ? err.message : String(err)}` });
      continue;
    }
    if (!isKernelEvent(parsed)) {
      corrupt.push({ line, error: "\u5F62\u72B6\u4E0D\u5408\u6CD5\uFF08\u7F3A seq/type/sessionId/ts\uFF09" });
      continue;
    }
    events.push(parsed);
  }
  events.sort((a, b) => a.seq - b.seq);
  const lastSeq = events.length > 0 ? events[events.length - 1].seq : 0;
  const gaps = [];
  let expected = events.length > 0 ? events[0].seq : 0;
  for (const event of events) {
    if (event.seq > expected)
      gaps.push([expected, event.seq - 1]);
    expected = Math.max(expected, event.seq + 1);
  }
  return { events, corrupt, lastSeq, gaps };
}
function planAppend(existing, incoming) {
  const bySeq = /* @__PURE__ */ new Map();
  for (const event of existing)
    bySeq.set(event.seq, event);
  const lastSeq = existing.length > 0 ? existing[existing.length - 1].seq : 0;
  const write = [];
  let skipped = 0;
  let conflicts = 0;
  for (const event of [...incoming].sort((a, b) => a.seq - b.seq)) {
    const seen = bySeq.get(event.seq);
    if (seen) {
      skipped += 1;
      if (JSON.stringify(seen) !== JSON.stringify(event))
        conflicts += 1;
      continue;
    }
    if (event.seq <= lastSeq) {
      write.push(event);
      bySeq.set(event.seq, event);
      continue;
    }
    write.push(event);
    bySeq.set(event.seq, event);
  }
  return { write, skipped, conflicts };
}
function appendEventStream(sink, opts = {}) {
  const seen = /* @__PURE__ */ new Map();
  for (const event of opts.existing ?? [])
    seen.set(event.seq, event);
  let written = 0;
  let skipped = 0;
  let conflicts = 0;
  const hadContent = (sink.size?.() ?? 0) > 0;
  let first = true;
  return {
    push(event) {
      const previous = seen.get(event.seq);
      if (previous) {
        skipped += 1;
        if (JSON.stringify(previous) !== JSON.stringify(event))
          conflicts += 1;
        return;
      }
      seen.set(event.seq, event);
      const line = serializeEvent(event);
      sink.append(first && hadContent ? `
${line}
` : `${line}
`);
      first = false;
      written += 1;
    },
    stats: () => ({ written, skipped, conflicts })
  };
}

// packages/core/dist/engine/request.js
function diffToolSurface(previous, next) {
  const before = new Set(previous);
  const after = new Set(next);
  const added = [];
  const removed = [];
  for (const name of after)
    if (!before.has(name))
      added.push(name);
  for (const name of before)
    if (!after.has(name))
      removed.push(name);
  added.sort();
  removed.sort();
  return { added, removed, changed: added.length > 0 || removed.length > 0 };
}
function toolSurfaceNote(diff) {
  if (!diff.changed)
    return null;
  const lines = ["\u3010\u5DE5\u5177\u9762\u53D8\u5316\u3011\u672C\u8F6E\u5F00\u59CB\uFF0C\u4F60\u53EF\u7528\u7684\u5DE5\u5177\u4E0E\u4E0A\u4E00\u8F6E\u4E0D\u540C\uFF1A"];
  if (diff.removed.length > 0) {
    lines.push(`- \u5DF2\u4E0D\u53EF\u7528\uFF1A${diff.removed.join("\u3001")}\uFF08\u4E0D\u8981\u518D\u8C03\u7528\u5B83\u4EEC\uFF1B\u9700\u8981\u65F6\u5148\u5411\u7528\u6237\u8BF4\u660E\uFF09`);
  }
  if (diff.added.length > 0) {
    lines.push(`- \u65B0\u53EF\u7528\uFF1A${diff.added.join("\u3001")}`);
  }
  lines.push("\u5176\u4F59\u5DE5\u5177\u4FDD\u6301\u4E0D\u53D8\u3002\u8BF7\u636E\u6B64\u8C03\u6574\u4E0B\u4E00\u6B65\u52A8\u4F5C\u3002");
  return lines.join("\n");
}

// packages/core/dist/engine/compaction.js
function planCompaction(messages, opts) {
  const windowTokens = Math.max(1024, Math.floor(opts.contextWindowTokens));
  const reserveTokens = Math.max(0, Math.floor(opts.reserveTokens ?? 16384));
  const keepRecentTokens = Math.max(0, Math.floor(opts.keepRecentTokens ?? 2e4));
  const minKeepRecent = Math.max(0, Math.floor(opts.minKeepRecent ?? 4));
  const triggerTokens = Math.max(1, windowTokens - reserveTokens);
  const usedTokens = estimateMessagesTokens(messages);
  if (usedTokens <= triggerTokens) {
    return { needed: false, cut: messages.length, triggerTokens, usedTokens, keptTokens: usedTokens };
  }
  let cut = messages.length;
  let kept = 0;
  let count = 0;
  while (cut > 0 && (kept < keepRecentTokens || count < minKeepRecent)) {
    const next = messages[cut - 1];
    if (!next)
      break;
    kept += estimateMessagesTokens([next]);
    cut -= 1;
    count += 1;
  }
  cut = alignToolBoundary(messages, cut);
  while (cut > 0 && messages[cut - 1]?.role === "system")
    cut -= 1;
  return { needed: true, cut, triggerTokens, usedTokens, keptTokens: kept };
}
function summarizeForCompaction(message, opts = {}) {
  const itemChars = Math.max(40, Math.floor(opts.summaryItemChars ?? 200));
  const toolChars = Math.max(itemChars, Math.floor(opts.toolResultChars ?? 2e3));
  const label = message.role === "user" ? "\u7528\u6237" : message.role === "assistant" ? "\u52A9\u624B" : message.role === "tool" ? "\u5DE5\u5177\u7ED3\u679C" : message.role;
  const raw = typeof message.content === "string" ? message.content : "";
  const text = raw.replace(/[ \t\r\n]+/g, " ").trim();
  const limit = message.role === "tool" ? toolChars : itemChars;
  const clipped = text.length > limit ? `${text.slice(0, limit)}\u2026` : text;
  const calls = (message.tool_calls ?? []).map((call) => call.name).join("\u3001");
  const suffix = calls ? `\uFF08\u8C03\u7528 ${calls}\uFF09` : "";
  return `- ${label}\uFF1A${clipped}${suffix}`;
}
function applyCompaction(messages, plan, opts = {}) {
  if (!plan.needed || plan.cut <= 0) {
    return { messages: [...messages], dropped: 0, summary: "" };
  }
  const head = messages.slice(0, plan.cut);
  const tail = messages.slice(plan.cut);
  const systems = head.filter((message) => message.role === "system" && !isSummary(message));
  const previous = head.filter(isSummary).map(summaryBody).filter(Boolean).join("\n");
  const lines = head.filter((message) => !isSummary(message) && message.role !== "system").map((message) => summarizeForCompaction(message, opts));
  const maxLines = Math.max(8, Math.floor(opts.maxLines ?? 60));
  let body = [previous, ...lines].filter(Boolean).join("\n");
  if (body) {
    const rows = body.split("\n");
    if (rows.length > maxLines) {
      const headCount = Math.min(5, Math.floor(maxLines / 3));
      const tailCount = Math.max(1, maxLines - headCount - 1);
      body = [
        ...rows.slice(0, headCount),
        `- \uFF08\u66F4\u65E9\u7684 ${rows.length - headCount - tailCount} \u884C\u5DF2\u6298\u53E0\uFF1B\u672C\u5730\u4F1A\u8BDD\u8BB0\u5F55\u4ECD\u4FDD\u7559\u539F\u6587\uFF09`,
        ...rows.slice(rows.length - tailCount)
      ].join("\n");
    }
  }
  const summaryMessage = {
    role: "system",
    content: `${LOOP_SUMMARY_MARKER}
${body}`
  };
  const next = [...systems, summaryMessage, ...tail];
  return { messages: next, dropped: lines.length, summary: `\u4E0A\u4E0B\u6587\u538B\u7F29\uFF1A${lines.length} \u6761\u65E9\u671F\u6D88\u606F \u2192 \u7EAA\u8981` };
}
function isSummary(message) {
  return typeof message.content === "string" && message.content.startsWith(LOOP_SUMMARY_MARKER);
}
function summaryBody(message) {
  if (typeof message.content !== "string")
    return "";
  const index = message.content.indexOf("\n");
  return index >= 0 ? message.content.slice(index + 1) : "";
}

// packages/core/dist/engine/recovery.js
var TOOL_OUTCOME_UNKNOWN = "TOOL_OUTCOME_UNKNOWN";
var INTERRUPTED_REASON = "\u4E0A\u4E00\u6B21\u8FD0\u884C\u88AB\u4E2D\u65AD\uFF08\u8FDB\u7A0B\u9000\u51FA/\u5D29\u6E83\uFF09\uFF0C\u672C\u8F6E\u5DF2\u6536\u675F";
function analyzeRun(events, sessionId) {
  const filtered = sessionId ? events.filter((event) => event.sessionId === sessionId) : [...events];
  filtered.sort((a, b) => a.seq - b.seq);
  let turn = 0;
  let step = 0;
  let open = false;
  let lastText = "";
  const calls = /* @__PURE__ */ new Map();
  const answered = /* @__PURE__ */ new Set();
  for (const event of filtered) {
    if (event.turn !== void 0)
      turn = Math.max(turn, event.turn);
    if (event.step !== void 0)
      step = Math.max(step, event.step);
    switch (event.type) {
      case "turn/start":
        open = true;
        calls.clear();
        answered.clear();
        lastText = "";
        break;
      case "turn/end":
        open = false;
        break;
      case "assistant/delta": {
        const text = event.data?.text;
        if (typeof text === "string")
          lastText += text;
        break;
      }
      case "tool/call": {
        const data = event.data ?? {};
        const toolCallId = typeof data.toolCallId === "string" ? data.toolCallId : "";
        if (toolCallId) {
          calls.set(toolCallId, {
            toolCallId,
            toolName: typeof data.toolName === "string" ? data.toolName : "unknown",
            ...event.step !== void 0 ? { step: event.step } : {}
          });
        }
        break;
      }
      case "tool/result": {
        const data = event.data ?? {};
        if (typeof data.toolCallId === "string")
          answered.add(data.toolCallId);
        break;
      }
      default:
        break;
    }
  }
  const openToolCalls = [...calls.values()].filter((call) => !answered.has(call.toolCallId));
  const lastSeq = filtered.length > 0 ? filtered[filtered.length - 1].seq : 0;
  return {
    sessionId: sessionId ?? filtered[filtered.length - 1]?.sessionId ?? "",
    interrupted: open,
    turn,
    step,
    openToolCalls,
    lastText,
    lastSeq
  };
}
function recoveryEvents(health) {
  const pending = [];
  for (const call of health.openToolCalls) {
    pending.push({
      type: "tool/result",
      turn: health.turn,
      ...call.step !== void 0 ? { step: call.step } : {},
      data: {
        toolCallId: call.toolCallId,
        toolName: call.toolName,
        result: {
          ok: false,
          content: `[\u4E2D\u65AD] \u4E0A\u4E00\u6B21\u8FD0\u884C\u5728 ${call.toolName} \u6267\u884C\u671F\u95F4\u9000\u51FA\uFF0C\u672C\u6B21\u8C03\u7528\u7684\u7ED3\u679C\u672A\u77E5\uFF08\u53EF\u80FD\u5DF2\u751F\u6548\uFF0C\u4E5F\u53EF\u80FD\u6CA1\u6709\uFF09\u3002\u8BF7\u5148\u6838\u5B9E\u5F53\u524D\u72B6\u6001\u518D\u51B3\u5B9A\u662F\u5426\u91CD\u8BD5\u3002`,
          error: TOOL_OUTCOME_UNKNOWN
        }
      }
    });
  }
  if (health.interrupted) {
    pending.push({
      type: "turn/end",
      turn: health.turn,
      data: {
        status: "aborted",
        reason: INTERRUPTED_REASON,
        finalText: health.lastText,
        usage: { rounds: health.turn, toolCalls: 0, totalTokens: 0, wallClockMs: 0 }
      }
    });
  }
  return pending;
}
function planRecovery(events, sessionId) {
  const health = analyzeRun(events, sessionId);
  return { health, pending: recoveryEvents(health) };
}

// packages/core/dist/sensitiveSteps.js
var SENSITIVE_CATEGORY_LABELS = {
  login: "\u767B\u5F55/\u8D26\u53F7",
  payment: "\u652F\u4ED8/\u4EA4\u6613",
  irreversible: "\u4E0D\u53EF\u64A4\u9500\u64CD\u4F5C"
};
var SENSITIVE_ACTION_TOOLS = [
  "browser_click",
  "browser_type",
  "browser_navigate",
  // Enter 可提交表单（真实键盘 + requestSubmit 兜底）、下拉可选中「确认支付」、拖拽可拖动确认滑块：
  // 三者都能完成不可撤销动作，漏在名单外等于敏感闸对它们失明。
  "browser_press_key",
  "browser_select",
  "browser_drag",
  "terminal_run"
];
var MAX_SCAN_CHARS = 8e3;
var MAX_SCAN_ITEMS = 40;
var MAX_DEPTH2 = 3;
var ZERO_WIDTH_RE = /[\u200b-\u200f\u2060\ufeff]/g;
var EXEMPT_PHRASES = ["\u6CE8\u518C\u8868", "\u6CE8\u518C\u4E2D\u5FC3", "\u6CE8\u518C\u673A", "\u5BC6\u7801\u5B66", "\u5BC6\u7801\u672C", "\u5BC6\u7801\u7B97\u6CD5"];
function normalizeSensitiveText(raw) {
  return String(raw ?? "").normalize("NFKC").replace(ZERO_WIDTH_RE, "").replace(/\s+/g, " ").trim().toLowerCase();
}
function latinWord(pattern) {
  return new RegExp(`(?<![a-z0-9])(?:${pattern})(?![a-z0-9])`);
}
var LATIN_RULES = [
  // 不可撤销
  { category: "irreversible", token: "unsubscribe", re: latinWord("un[-_ ]?subscribe") },
  { category: "irreversible", token: "delete account", re: latinWord("delete[-_ ]?(?:my[-_ ]?)?account") },
  { category: "irreversible", token: "deactivate account", re: latinWord("(?:deactivate|close)[-_ ]?(?:my[-_ ]?)?account") },
  { category: "irreversible", token: "wipe/erase all", re: latinWord("wipe|erase[-_ ]?all") },
  // 支付/交易
  { category: "payment", token: "pay/payment", re: latinWord("pay|payment|payments") },
  { category: "payment", token: "checkout", re: latinWord("checkout|check[-_ ]?out") },
  { category: "payment", token: "purchase", re: latinWord("purchase|buy[-_ ]?now") },
  { category: "payment", token: "transfer/remit", re: latinWord("transfer|remit(?:tance)?") },
  { category: "payment", token: "billing", re: latinWord("billing") },
  { category: "payment", token: "recharge/top-up", re: latinWord("recharge|top[-_ ]?up") },
  { category: "payment", token: "subscribe", re: latinWord("subscribe|subscription") },
  // 登录/账号
  { category: "login", token: "log in/login", re: latinWord("log[-_ ]?in") },
  { category: "login", token: "sign in", re: latinWord("sign[-_ ]?in") },
  { category: "login", token: "sign up", re: latinWord("sign[-_ ]?up") },
  { category: "login", token: "register", re: latinWord("register") },
  { category: "login", token: "password", re: latinWord("password|passwd|passcode") },
  { category: "login", token: "2FA/OTP", re: latinWord("2fa|otp") }
];
var CJK_RULES = [
  { category: "irreversible", token: "\u5220\u9664\u8D26\u6237" },
  { category: "irreversible", token: "\u5220\u9664\u8D26\u53F7" },
  { category: "irreversible", token: "\u6CE8\u9500\u8D26\u6237" },
  { category: "irreversible", token: "\u6CE8\u9500\u8D26\u53F7" },
  { category: "irreversible", token: "\u6CE8\u9500" },
  { category: "irreversible", token: "\u9000\u8BA2" },
  { category: "payment", token: "\u786E\u8BA4\u8BA2\u5355" },
  { category: "payment", token: "\u652F\u4ED8" },
  { category: "payment", token: "\u4ED8\u6B3E" },
  { category: "payment", token: "\u8D2D\u4E70" },
  { category: "payment", token: "\u4E0B\u5355" },
  { category: "payment", token: "\u8F6C\u8D26" },
  { category: "payment", token: "\u6C47\u6B3E" },
  { category: "payment", token: "\u5145\u503C" },
  { category: "login", token: "\u767B\u5F55" },
  { category: "login", token: "\u767B\u9646" },
  { category: "login", token: "\u6CE8\u518C" },
  { category: "login", token: "\u5BC6\u7801" },
  { category: "login", token: "\u9A8C\u8BC1\u7801" }
];
var CATEGORY_ORDER = ["irreversible", "payment", "login"];
function verdict(category, reason) {
  return { sensitive: true, category, reason };
}
function hit(category, detail) {
  return verdict(category, `\u654F\u611F\u6B65\u9AA4\uFF1A${SENSITIVE_CATEGORY_LABELS[category]}\uFF08${detail}\uFF09`);
}
function asRecord2(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : null;
}
function collectStrings(value, out = [], depth = 0) {
  if (depth > MAX_DEPTH2 || value == null)
    return out;
  if (typeof value === "string") {
    if (out.length < MAX_SCAN_ITEMS && out.join(" ").length < MAX_SCAN_CHARS)
      out.push(value);
    return out;
  }
  if (Array.isArray(value)) {
    for (const item of value.slice(0, MAX_SCAN_ITEMS))
      collectStrings(item, out, depth + 1);
    return out;
  }
  const rec = asRecord2(value);
  if (rec) {
    for (const item of Object.values(rec).slice(0, MAX_SCAN_ITEMS))
      collectStrings(item, out, depth + 1);
  }
  return out;
}
function compactForCjk(spaced) {
  let text = spaced.replace(/\s+/g, "");
  for (const phrase of EXEMPT_PHRASES)
    text = text.split(phrase).join(" ");
  return text;
}
function matchText(raw) {
  const spaced = normalizeSensitiveText(raw);
  if (!spaced)
    return { sensitive: false, category: null };
  const compact = compactForCjk(spaced);
  for (const category of CATEGORY_ORDER) {
    const cjk = CJK_RULES.find((rule) => rule.category === category && compact.includes(rule.token));
    if (cjk)
      return hit(category, `\u547D\u4E2D\u300C${cjk.token}\u300D`);
    const latin = LATIN_RULES.find((rule) => rule.category === category && rule.re.test(spaced));
    if (latin)
      return hit(category, `\u547D\u4E2D\u300C${latin.token}\u300D`);
  }
  return { sensitive: false, category: null };
}
function classifyBrowserAction(params) {
  const text = collectStrings(params).join(" \n ");
  return matchText(text);
}
function parseUrlTarget(rawUrl) {
  let parsed;
  try {
    parsed = new URL(/^[a-z][a-z0-9+.-]*:/i.test(rawUrl) ? rawUrl : `https://${rawUrl}`);
  } catch {
    return null;
  }
  const hostLabels = parsed.hostname.toLowerCase().split(".").filter(Boolean);
  let pathname = parsed.pathname;
  try {
    pathname = decodeURIComponent(pathname);
  } catch {
  }
  const pathTokens = pathname.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  return { hostLabels, pathTokens };
}
var HOST_LABELS = {
  irreversible: ["unsubscribe", "delete-account", "close-account"],
  payment: ["pay", "payment", "payments", "checkout", "billing", "paypal", "alipay", "stripe", "braintree", "adyen"],
  login: ["login", "signin", "sign-in", "auth", "accounts", "account", "sso", "idp", "secure", "passport"]
};
var PATH_TOKENS = {
  irreversible: ["unsubscribe", "delete", "deactivate", "close"],
  payment: [
    "pay",
    "payment",
    "payments",
    "checkout",
    "purchase",
    "order",
    "orders",
    "billing",
    "transfer",
    "remittance",
    "subscribe",
    "subscription",
    "recharge",
    "topup"
  ],
  login: ["login", "signin", "signup", "register", "auth", "oauth", "authorize", "password", "passwd", "sso", "mfa", "2fa"]
};
function classifyUrl(rawUrl) {
  const target = parseUrlTarget(rawUrl);
  if (!target) {
    return matchText(rawUrl.split(/[?#]/)[0]);
  }
  for (const category of CATEGORY_ORDER) {
    const label = target.hostLabels.find((item) => HOST_LABELS[category].includes(item));
    if (label)
      return hit(category, `\u57DF\u540D\u542B\u300C${label}\u300D`);
    const token = target.pathTokens.find((item) => PATH_TOKENS[category].includes(item));
    if (token)
      return hit(category, `\u8DEF\u5F84\u542B\u300C${token}\u300D`);
  }
  return { sensitive: false, category: null };
}
function classifyNavigate(input) {
  const rec = asRecord2(input.params);
  const explicit = typeof input.url === "string" ? input.url.trim() : "";
  const fromParams = typeof rec?.url === "string" ? rec.url.trim() : "";
  const rawUrl = explicit || fromParams;
  if (rawUrl) {
    const byUrl = classifyUrl(rawUrl);
    if (byUrl.sensitive)
      return byUrl;
  }
  const rest = collectStrings(rec ? { ...rec, url: void 0 } : input.params).join(" \n ");
  return matchText(rest);
}
var TERMINAL_RULES = [
  { token: "rm \u9012\u5F52/\u5F3A\u5236", re: /\brm\s+(?:-[a-z]*[rf][a-z]*\s+)+/ },
  { token: "rmdir /s", re: /\brmdir\s+(?:\/[a-z]*s|\/q)/ },
  { token: "del \u6C38\u4E45\u5220\u9664", re: /\bdel\s+(?:\/[a-z]+\s+)*[^\s|&;<>]+/ },
  { token: "Remove-Item \u9012\u5F52/\u5F3A\u5236", re: /\b(?:remove-item|ri)\b[^|]*-(?:recurse|force)/ },
  { token: "format \u78C1\u76D8", re: /\bformat\s+[a-z]:/ },
  { token: "mkfs/diskpart", re: /\b(?:mkfs|diskpart)\b/ },
  { token: "dd \u5199\u76D8", re: /\bdd\s+if=/ },
  { token: "\u5173\u673A/\u91CD\u542F", re: /\b(?:shutdown|reboot|poweroff|halt|stop-computer|restart-computer)\b/ },
  { token: "DROP DATABASE/TABLE", re: /\bdrop\s+(?:database|schema|table)\b/ },
  { token: "TRUNCATE TABLE", re: /\btruncate\s+table\b/ },
  { token: "DELETE FROM", re: /\bdelete\s+from\b/ },
  { token: "git push --force", re: /\bgit\s+push\b[^|]*\s(?:--force|-f)\b/ },
  { token: "git reset --hard", re: /\bgit\s+reset\s+--hard\b/ },
  { token: "git clean -fdx", re: /\bgit\s+clean\s+-[a-z]*[fdx]/ },
  { token: "reg delete", re: /\breg\s+delete\b/ },
  { token: "cipher /w", re: /\bcipher\s+\/w/ },
  { token: "bcdedit", re: /\bbcdedit\b/ },
  { token: "curl|bash \u7BA1\u9053\u6267\u884C", re: /\b(?:curl|wget)\s+[^|]*\|\s*(?:bash|sh|zsh)\b/ }
];
function classifyTerminal(params) {
  const rec = asRecord2(params);
  const command = typeof rec?.command === "string" ? rec.command : typeof rec?.cmd === "string" ? rec.cmd : collectStrings(params).join(" ");
  const spaced = normalizeSensitiveText(command);
  if (!spaced)
    return { sensitive: false, category: null };
  const hard = hardRuleCheck(spaced);
  if (hard.blocked) {
    return hit("irreversible", hard.reason ?? "\u547D\u4E2D\u5371\u9669\u547D\u4EE4\u89C4\u5219");
  }
  for (const rule of TERMINAL_RULES) {
    if (rule.re.test(spaced))
      return hit("irreversible", `\u547D\u4EE4\u5339\u914D\u300C${rule.token}\u300D`);
  }
  return { sensitive: false, category: null };
}
function classifySensitiveStep(input) {
  const toolName = normalizeSensitiveText(input?.toolName ?? "");
  if (!toolName || !SENSITIVE_ACTION_TOOLS.includes(toolName)) {
    return { sensitive: false, category: null };
  }
  if (toolName === "terminal_run")
    return classifyTerminal(input.params);
  if (toolName === "browser_navigate")
    return classifyNavigate(input);
  return classifyBrowserAction(input.params);
}

// packages/core/dist/toolPolicy.js
function toolTargetOf(category, args) {
  if (!args)
    return void 0;
  const str = (key) => {
    const value = args[key];
    return typeof value === "string" && value.length > 0 ? value : void 0;
  };
  if (category === "terminal")
    return str("command") ?? str("cmd");
  if (category === "write" || category === "read")
    return str("path");
  return void 0;
}
function decideToolCall(input) {
  const category = categoryForToolPermissions(input.toolPermissions);
  const target = toolTargetOf(category, input.args);
  const base = { category, ...target ? { target } : {} };
  const deny = (code, reason, extra = {}) => ({
    action: "deny",
    code,
    reason,
    ...base,
    rememberable: false,
    ...extra
  });
  if (!canUseTool({ toolAllowlist: input.agent.toolAllowlist }, input.toolName)) {
    return deny("agent-tool-denied", `Agent \u6743\u9650\u672A\u5305\u542B\u5DE5\u5177 ${input.toolName}\uFF08\u767D\u540D\u5355\u62E6\u622A\uFF09`);
  }
  if (!input.assembled || !input.sandbox) {
    return deny("not-assembled", "\u5DE5\u5177\u6267\u884C\u5668\u672A\u88C5\u914D\uFF08registry/sandbox \u7F3A\u5931\uFF09");
  }
  const policyDecision = input.permissions ? decisionFor(input.permissions, category) : null;
  if (policyDecision === "deny") {
    return deny("policy-denied", `\u6743\u9650\u8BBE\u7F6E\u62D2\u7EDD\u8BE5\u7C7B\u522B\u5DE5\u5177\uFF08${category}\uFF09`);
  }
  if (input.sandbox.action === "deny") {
    return deny("sandbox-denied", `\u6743\u9650\u62D2\u7EDD\uFF1A${input.sandbox.reason}`);
  }
  if (input.rule && input.rule.action === "deny") {
    return deny("rule-denied", `\u89C4\u5219\u7981\u6B62\uFF1A${input.rule.reason ?? "\u88AB\u89C4\u5219\u62E6\u622A"}`);
  }
  if (!input.known) {
    return deny("unknown-tool", `\u672A\u77E5\u5DE5\u5177 ${input.toolName}\uFF08\u4E0D\u5728\u6CE8\u518C\u8868\uFF09`);
  }
  const sensitive = classifySensitiveStep({ toolName: input.toolName, params: input.args });
  const forceSensitiveConfirm = sensitive.sensitive && (input.sensitiveAlwaysConfirm ?? true);
  const needsConfirm = forceSensitiveConfirm || input.sandbox.action === "confirm" && policyDecision !== "allow";
  if (needsConfirm) {
    if (input.autoConfirm) {
      if (forceSensitiveConfirm) {
        return deny("scheduled-sensitive-blocked", `\u5B9A\u65F6\u4EFB\u52A1\u4E0D\u4F1A\u81EA\u52A8\u6267\u884C\u654F\u611F\u6B65\u9AA4\uFF1A${sensitive.reason ?? "\u9700\u8981\u4EBA\u5DE5\u786E\u8BA4"}`, {
          rememberable: false,
          ...sensitive.sensitive ? { sensitive: { ...sensitive.category ? { category: sensitive.category } : {}, ...sensitive.reason ? { reason: sensitive.reason } : {} } } : {}
        });
      }
      return { action: "allow", code: "ok", reason: "\u5B9A\u65F6\u4EFB\u52A1\u9884\u6388\u6743\u653E\u884C", ...base, rememberable: true };
    }
    return {
      action: "confirm",
      code: forceSensitiveConfirm ? "sensitive-confirm" : input.sandbox.action === "confirm" ? "sandbox-confirm" : "policy-confirm",
      reason: forceSensitiveConfirm ? sensitive.reason ?? "\u654F\u611F\u6B65\u9AA4\uFF0C\u9700\u8981\u786E\u8BA4" : input.sandbox.reason || "\u8BE5\u64CD\u4F5C\u9700\u8981\u786E\u8BA4",
      ...base,
      // 敏感步骤不写会话白名单：allow-session 对敏感动作降级为 allow-once。
      rememberable: !forceSensitiveConfirm,
      ...sensitive.sensitive ? { sensitive: { ...sensitive.category ? { category: sensitive.category } : {}, ...sensitive.reason ? { reason: sensitive.reason } : {} } } : {}
    };
  }
  return { action: "allow", code: "ok", reason: "\u5141\u8BB8", ...base, rememberable: true };
}

// packages/core/dist/approval.js
var DEFAULT_TIMEOUT_MS = 3e5;
var DEFAULT_VOTERS = ["ui"];
var ApprovalBroker = class {
  opts;
  pending = /* @__PURE__ */ new Map();
  timeoutMs;
  defaultVoters;
  now;
  constructor(opts = {}) {
    this.opts = opts;
    this.timeoutMs = Math.max(1, Math.floor(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS));
    this.defaultVoters = opts.voters && opts.voters.length > 0 ? [...opts.voters] : DEFAULT_VOTERS;
    this.now = opts.now ?? (() => Date.now());
  }
  /**
   * 发起一次确认。
   *
   * 同一个 eventId 再次调用（重连、重试、另一个端刷新）返回**同一个 Promise**，
   * 不会产生第二个弹窗、也不会重置超时——否则「重连」会变成「无限续命」。
   */
  request(request) {
    const existing = this.pending.get(request.eventId);
    if (existing)
      return existing.promise;
    const voters = new Set(request.voters && request.voters.length > 0 ? request.voters : this.defaultVoters);
    let resolve;
    const promise = new Promise((res) => {
      resolve = res;
    });
    const entry = {
      request,
      voters,
      resolve,
      promise,
      timer: null,
      requestedAt: this.now()
    };
    const timeout = Math.max(1, Math.floor(request.timeoutMs ?? this.timeoutMs));
    entry.timer = setTimeout(() => {
      this.settle(request.eventId, {
        choice: "deny",
        customReason: `\u786E\u8BA4\u8D85\u65F6\uFF08${timeout}ms\uFF09\uFF0C\u6309\u62D2\u7EDD\u7ED3\u7B97`,
        settledBy: "timeout"
      });
    }, timeout);
    entry.timer.unref?.();
    this.pending.set(request.eventId, entry);
    try {
      this.opts.onRequested?.(this.snapshot(entry));
    } catch {
    }
    return promise;
  }
  /**
   * 某端表态。
   *
   * 语义：
   *   · 未知 eventId / 已结算 / 该端不在投票集合 / 该端已经 pass 过 → false（幂等，不报错）；
   *   · deny 与 allow 一样立即结算（不需要等其它端：拒绝是安全方向，越早结算越好）；
   *   · pass 只移除自己；所有端都 pass 时按**默认拒绝**结算。
   */
  respond(eventId, voter, choice, customReason) {
    const entry = this.pending.get(eventId);
    if (!entry)
      return false;
    if (!entry.voters.has(voter))
      return false;
    if (choice === "pass") {
      entry.voters.delete(voter);
      if (entry.voters.size === 0) {
        this.settle(eventId, {
          choice: "deny",
          customReason: customReason ?? "\u6240\u6709\u7AEF\u90FD\u628A\u786E\u8BA4\u4EA4\u7ED9\u5BF9\u65B9\uFF0C\u6309\u62D2\u7EDD\u7ED3\u7B97",
          settledBy: "vote-exhausted"
        });
      }
      return true;
    }
    this.settle(eventId, { choice, settledBy: "client", by: voter, ...customReason ? { customReason } : {} });
    return true;
  }
  /** 当前未结算的确认（重连的端据此恢复弹窗，不必等用户重新触发）。 */
  list() {
    return [...this.pending.values()].map((entry) => this.snapshot(entry));
  }
  has(eventId) {
    return this.pending.has(eventId);
  }
  /** 会话终止/应用退出：全部按拒绝结算并通知（避免残留遮罩与悬挂的工具调用）。 */
  clearAll(reason = "\u4F1A\u8BDD\u7EC8\u6B62\uFF0C\u6309\u62D2\u7EDD\u7ED3\u7B97") {
    const ids = [...this.pending.keys()];
    for (const eventId of ids) {
      this.settle(eventId, { choice: "deny", customReason: reason, settledBy: "cleared" });
    }
    return ids.length;
  }
  get size() {
    return this.pending.size;
  }
  snapshot(entry) {
    return {
      eventId: entry.request.eventId,
      toolName: entry.request.toolName,
      ...entry.request.target ? { target: entry.request.target } : {},
      ...entry.request.reason ? { reason: entry.request.reason } : {},
      awaiting: [...entry.voters],
      requestedAt: entry.requestedAt
    };
  }
  settle(eventId, outcome) {
    const entry = this.pending.get(eventId);
    if (!entry)
      return;
    this.pending.delete(eventId);
    if (entry.timer)
      clearTimeout(entry.timer);
    entry.resolve(outcome);
    try {
      this.opts.onSettled?.({ ...outcome, eventId });
    } catch {
    }
  }
};

// packages/core/dist/soul/stages.js
var STAGE_WHEN = {
  plan: "\u4E8B\u60C5\u8BF4\u4E0D\u6E05\u3001\u8981\u5148\u62C6\u5F00\u65F6",
  research: "\u5979\u4E0D\u77E5\u9053\u3001\u6216\u9700\u8981\u539F\u59CB\u6765\u6E90\u65F6",
  browse: "\u8981\u53BB\u770B\u4E00\u4E2A\u5177\u4F53\u9875\u9762\u65F6",
  interact: "\u8981\u5728\u9875\u9762\u4E0A\u70B9\u3001\u586B\u3001\u7FFB\u9875\u65F6",
  workspace: "\u8981\u843D\u6210\u6587\u4EF6\u3001\u8DD1\u547D\u4EE4\u3001\u505A\u8868\u683C\u65F6",
  delegate: "\u8981\u5E76\u884C\u3001\u8981\u67E5\u65E7\u8D26\u3001\u8981\u6C89\u6DC0\u7ECF\u9A8C\u65F6"
};
var STAGE_TRIGGERS = {
  plan: [],
  research: [
    "\u67E5\u4E00\u4E0B",
    "\u67E5\u67E5",
    "\u641C\u4E00\u4E0B",
    "\u641C\u7D22",
    "\u627E\u8D44\u6599",
    "\u662F\u4EC0\u4E48",
    "\u4E3A\u4EC0\u4E48",
    "\u600E\u4E48",
    "\u767E\u79D1",
    "\u6587\u6863",
    "\u6700\u65B0",
    "\u5B98\u7F51",
    "\u6765\u6E90",
    "\u786E\u8BA4\u4E00\u4E0B",
    "\u6838\u5B9E"
  ],
  browse: [
    "\u7F51\u9875",
    "\u7F51\u7AD9",
    "\u9875\u9762",
    "\u6253\u5F00",
    "\u7F51\u5740",
    "\u94FE\u63A5",
    "http://",
    "https://",
    "\u6D4F\u89C8\u5668"
  ],
  interact: [
    "\u70B9\u51FB",
    "\u70B9\u4E00\u4E0B",
    "\u586B\u5199",
    "\u586B\u4E00\u4E0B",
    "\u767B\u5F55",
    "\u767B\u9646",
    "\u4E0B\u5355",
    "\u63D0\u4EA4",
    "\u9009\u4E00\u4E2A",
    "\u9009\u62E9",
    "\u4E0A\u4F20",
    "\u52FE\u9009",
    "\u7FFB\u9875",
    "\u6EDA\u52A8",
    "\u62D6"
  ],
  workspace: [
    "\u6587\u4EF6",
    "\u6587\u4EF6\u5939",
    "\u4EE3\u7801",
    "\u811A\u672C",
    "\u8FD0\u884C",
    "\u6267\u884C",
    "\u547D\u4EE4",
    "excel",
    "xlsx",
    "word",
    "docx",
    "pdf",
    "\u8868\u683C",
    "\u4FDD\u5B58",
    "\u5199\u5165",
    "\u8BFB\u53D6",
    "\u5BFC\u51FA",
    "\u6539\u6210",
    "\u6574\u7406\u6210",
    "\u6C47\u603B",
    "\u5408\u5E76",
    "\u91CD\u547D\u540D",
    "\u5220\u9664"
  ],
  delegate: [
    "\u5E76\u884C",
    "\u540C\u65F6",
    "\u51E0\u4E2A\u4EFB\u52A1",
    "\u591A\u4E2A\u4EFB\u52A1",
    "\u5B50\u4EFB\u52A1",
    "\u59D4\u6D3E",
    "\u5206\u5DE5",
    "\u4EE5\u524D\u7684",
    "\u4E0A\u6B21\u8BF4\u7684",
    "\u8BB0\u5FC6",
    "\u7ECF\u9A8C",
    "\u6280\u80FD"
  ]
};
var DELIVERY_WORDS = [
  "\u5E2E\u6211",
  "\u66FF\u6211",
  "\u7ED9\u6211\u505A",
  "\u7ED9\u6211\u5199",
  "\u6574\u7406\u6210",
  "\u5BFC\u51FA",
  "\u751F\u6210",
  "\u505A\u4E00\u4E2A",
  "\u5199\u4E00\u4E2A",
  "\u5F04\u4E00\u4E2A",
  "\u641E\u5B9A",
  "\u8DD1\u4E00\u4E0B",
  "\u6267\u884C\u4E00\u4E0B",
  "\u6279\u91CF"
];
function stageViews() {
  const byId = new Map(LOOP_STAGE_CATALOG.map((stage) => [stage.id, stage]));
  return LOOP_STAGE_IDS.map((id) => {
    const def = byId.get(id);
    const tools = def?.tools ?? [];
    return {
      id,
      name: def?.name ?? id,
      nameEn: def?.nameEn ?? id,
      when: STAGE_WHEN[id],
      tools,
      toolCount: tools.length,
      prompt: def?.prompt ?? ""
    };
  });
}
function hitStages(text) {
  const value = (text ?? "").trim();
  if (!value)
    return [];
  return LOOP_STAGE_IDS.filter((id) => STAGE_TRIGGERS[id].some((word) => value.includes(word)));
}
function hasDeliverySignal(text) {
  const value = text ?? "";
  return DELIVERY_WORDS.some((word) => value.includes(word));
}

// packages/core/dist/soul/decide.js
var COMPANION_RE = [
  /^(你好|您好|嗨|哈喽|哈啰|hi|hello|hey|早上好|下午好|晚上好|晚安|早安)[呀啊哦~～!！。.，, ]*$/i,
  /^(谢谢|多谢|感谢|thx|thanks|thank you)[你您啦啊!！。.，, ]*$/i,
  /^(再见|拜拜|晚安|回头见|下次见|bye|see you)[啦啊!！。.，, ]*$/i,
  /^(嗯+|哦+|好|好的|好呀|收到|明白|了解|ok|okay|行|可以|知道了)[啊呀!！。.，, ]*$/i
];
var SELF_REF_WORDS = [
  "\u4F60\u81EA\u5DF1",
  "\u4F60\u4E86\u89E3\u4F60",
  "\u4F60\u6709\u610F\u8BC6",
  "\u4F60\u662F\u600E\u4E48\u60F3",
  "\u4F60\u5B66\u8FC7",
  "\u4F60\u4F1A\u4EC0\u4E48",
  "\u4F60\u80FD\u505A\u4EC0\u4E48",
  "\u4F60\u6709\u4EC0\u4E48\u7231\u597D",
  "\u4F60\u6700\u8FD1\u5728\u5FD9",
  "\u4F60\u8BFB\u8FC7",
  "\u4F60\u7684\u54C1\u5473",
  "\u4F60\u7684\u5FC3\u60C5",
  "\u4F60\u7684\u611F\u53D7",
  "\u4F60\u8BB0\u5F97",
  "\u7ECF\u5386\u4E86\u4EC0\u4E48",
  "\u4F60\u60F3\u4EC0\u4E48",
  "\u4F60\u662F\u8C01",
  "\u4F60\u53EB\u4EC0\u4E48",
  "\u4F60\u591A\u5927",
  "\u4F60\u73B0\u5728\u5FC3\u60C5",
  "\u4F60\u8FD8\u597D\u5417"
];
var QUESTION_TAIL_RE = /[?？]\s*$/;
var QUESTION_PARTICLE_RE = /(吗|么|呢)[?？]?\s*$/;
var QUESTION_AB_RE = /(.)不\1|(.)没\2/;
var QUESTION_WORDS = [
  "\u4EC0\u4E48",
  "\u4E3A\u4EC0\u4E48",
  "\u600E\u4E48",
  "\u600E\u6837",
  "\u54EA",
  "\u8C01",
  "\u51E0",
  "\u591A\u5C11",
  "\u662F\u4E0D\u662F",
  "\u80FD\u4E0D\u80FD",
  "\u4F1A\u4E0D\u4F1A",
  "\u6709\u6CA1\u6709",
  "\u8981\u4E0D\u8981",
  "\u5982\u4F55",
  "\u662F\u5426"
];
var ACCEPT_WORDS = [
  "\u8981\u80FD",
  "\u53EF\u4EE5\u6309",
  "\u6309",
  "\u8981\u542B",
  "\u8981\u6709",
  "\u8981\u5E26",
  "\u81F3\u5C11",
  "\u4E0D\u8D85\u8FC7",
  "\u5FC5\u987B",
  "\u4E0D\u80FD",
  "\u4E0D\u8981",
  "\u5168\u90E8",
  "\u6240\u6709",
  "\u90FD",
  "\u6BCF\u4E2A",
  "\u5B8C\u6574",
  "\u8986\u76D6"
];
var ARTIFACT_RULES = [
  { re: /excel|xlsx|表格/i, text: "\u8981\u843D\u6210\u53EF\u6253\u5F00\u7684\u8868\u683C\u6587\u4EF6" },
  { re: /word|docx/i, text: "\u8981\u843D\u6210\u53EF\u6253\u5F00\u7684\u6587\u6863\u6587\u4EF6" },
  { re: /pdf/i, text: "\u8981\u843D\u6210\u53EF\u6253\u5F00\u7684 PDF" },
  { re: /csv/i, text: "\u8981\u843D\u6210\u53EF\u6253\u5F00\u7684 CSV" },
  { re: /json/i, text: "\u8981\u843D\u6210\u5408\u6CD5 JSON" },
  { re: /图片|截图|png|jpg|jpeg/i, text: "\u8981\u843D\u6210\u53EF\u67E5\u770B\u7684\u56FE\u7247" },
  { re: /代码|脚本|py|ts|js/i, text: "\u8981\u843D\u6210\u53EF\u8FD0\u884C\u7684\u6587\u4EF6" }
];
function isCompanion(text) {
  return COMPANION_RE.some((re) => re.test(text));
}
function isSelfReference(text) {
  return SELF_REF_WORDS.some((word) => text.includes(word));
}
function isQuestion(text) {
  const value = (text ?? "").trim().replace(/[。.]\s*$/, "");
  if (!value)
    return false;
  if (QUESTION_TAIL_RE.test(value))
    return true;
  if (QUESTION_PARTICLE_RE.test(value))
    return true;
  if (QUESTION_AB_RE.test(value))
    return true;
  return QUESTION_WORDS.some((word) => value.includes(word));
}
function extractAcceptance(text) {
  const value = (text ?? "").trim();
  if (!value)
    return { acceptance: null, note: "\u7A7A\u8F93\u5165\uFF0C\u6CA1\u6709\u53EF\u9A8C\u6536\u7684\u5185\u5BB9\u3002" };
  const parts = [];
  for (const rule of ARTIFACT_RULES) {
    if (rule.re.test(value) && !parts.includes(rule.text)) {
      parts.push(rule.text);
      break;
    }
  }
  const clauses = value.split(/[，,；;。\n]/).map((s) => s.trim()).filter(Boolean);
  for (const clause of clauses) {
    if (clause.length < 2 || clause.length > 40)
      continue;
    if (!ACCEPT_WORDS.some((word) => clause.includes(word)))
      continue;
    if (DELIVERY_WORDS.some((word) => clause.startsWith(word)))
      continue;
    if (!parts.includes(clause))
      parts.push(clause);
  }
  if (parts.length === 0) {
    return {
      acceptance: null,
      note: "\u7528\u6237\u8BF4\u8981\u52A8\u624B\u4F46\u6CA1\u7ED9\u51FA\u53EF\u6838\u5BF9\u7684\u4EA7\u7269\u6216\u7EA6\u675F\uFF0C\u6211\u62BD\u4E0D\u51FA\u9A8C\u6536\u6807\u51C6\uFF1B\u5FC5\u987B\u5148\u95EE\u4E00\u53E5\u3002"
    };
  }
  return { acceptance: parts.slice(0, 4).join("\uFF1B"), note: "\u4ECE\u7528\u6237\u539F\u8BDD\u91CC\u7684\u4EA7\u7269\u5F62\u6001\u4E0E\u663E\u5F0F\u7EA6\u675F\u62BD\u53D6\uFF0C\u672A\u52A0\u5DE5\u3002" };
}
function decide(rawText) {
  const text = (rawText ?? "").trim();
  if (!text) {
    return done("companion", [], "\u7A7A\u8F93\u5165\uFF0C\u6CA1\u6709\u53EF\u5224\u65AD\u7684\u610F\u5411\u3002", 0, null, "\u7A7A\u8F93\u5165\uFF0C\u6CA1\u6709\u53EF\u9A8C\u6536\u7684\u5185\u5BB9\u3002");
  }
  const hits = hitStages(text);
  const delivers = hasDeliverySignal(text);
  const selfRef = isSelfReference(text);
  const asks = isQuestion(text);
  let mode;
  let reason;
  if (isCompanion(text)) {
    mode = "companion";
    reason = "\u8FD9\u662F\u62DB\u547C/\u611F\u8C22/\u544A\u522B/\u77ED\u786E\u8BA4\uFF0C\u4E0D\u9700\u8981\u52A8\u5668\u3002";
  } else if (selfRef && !delivers) {
    mode = "reflect";
    reason = "\u8FD9\u662F\u5728\u95EE\u5979\u81EA\u5DF1\uFF0C\u4E0D\u6D89\u53CA\u5668\u7269\u3002";
  } else if (hits.length > 0 && (delivers || hits.includes("workspace") || hits.includes("interact"))) {
    mode = "delegate";
    reason = "\u6709\u660E\u786E\u4EA7\u7269\u4FE1\u53F7\u4E14\u9700\u8981\u52A8\u5668\uFF0C\u8D70\u4EE3\u52B3\u3002";
  } else if (hits.length > 0) {
    mode = "quest";
    reason = "\u5979\u5728\u8FD9\u4E9B\u4E8B\u4E0A\u4E0D\u4E00\u5B9A\u77E5\u9053\uFF0C\u5148\u9A71\u52A8\u53BB\u67E5\u3002";
  } else if (delivers) {
    mode = "delegate";
    reason = "\u7528\u6237\u8868\u8FBE\u4E86\u8981\u52A8\u624B\uFF0C\u4F46\u6CA1\u8BF4\u6E05\u5E72\u4EC0\u4E48\uFF0C\u5148\u7ACB\u8BA1\u5212\u95EE\u6E05\u3002";
  } else if (asks) {
    mode = "quest";
    reason = "\u662F\u4E2A\u95EE\u53E5\u4F46\u5979\u53EF\u80FD\u7B54\u4E0D\u4E0A\uFF0C\u8D70\u6C42\u7D22\u3002";
  } else {
    mode = "companion";
    reason = "\u6CA1\u6709\u4EFB\u52A1\u4FE1\u53F7\uFF0C\u5F53\u804A\u5929\u3002";
  }
  let stages;
  if (mode === "companion" || mode === "reflect") {
    stages = [];
  } else if (mode === "quest") {
    stages = ["research"];
    if (hits.includes("browse"))
      stages.push("browse");
  } else {
    stages = [...hits];
    if (stages.length === 0)
      stages = ["plan"];
    if (stages.length >= 3 && !stages.includes("plan")) {
      stages.unshift("plan");
    }
    const asksOldContext = ["\u4EE5\u524D", "\u4E0A\u6B21", "\u8BB0\u5FC6", "\u7ECF\u9A8C"].some((w) => text.includes(w));
    if (asksOldContext && !stages.includes("delegate"))
      stages.push("delegate");
  }
  let acceptance;
  let acceptanceNote;
  if (mode === "delegate" && hits.length === 0) {
    acceptance = null;
    acceptanceNote = "\u7528\u6237\u8BF4\u8981\u52A8\u624B\u4F46\u6CA1\u8BF4\u6E05\u505A\u4EC0\u4E48\uFF0C\u6211\u62BD\u4E0D\u51FA\u9A8C\u6536\u6807\u51C6\uFF1B\u5FC5\u987B\u5148\u95EE\u4E00\u53E5\u3002";
  } else if (mode === "companion" || mode === "reflect") {
    acceptance = null;
    acceptanceNote = "\u8FD9\u4E00\u6A21\u5F0F\u4E0D\u52A8\u5668\uFF0C\u4E0D\u9700\u8981\u9A8C\u6536\u6807\u51C6\u3002";
  } else {
    const extracted = extractAcceptance(text);
    acceptance = extracted.acceptance;
    acceptanceNote = extracted.note;
  }
  let confidence = (delivers ? 0.4 : 0) + Math.min(0.4, 0.13 * hits.length);
  if (mode === "delegate" && acceptance === null && hits.length === 0) {
    confidence = Math.min(confidence, 0.4);
  }
  confidence = Math.round(Math.min(0.95, Math.max(0, confidence)) * 100) / 100;
  return done(mode, stages, reason, confidence, acceptance, acceptanceNote, mode === "quest" ? QUEST_ASK_TOOLS : void 0);
}
var QUEST_ASK_TOOLS = ["delegate_research", "subagent_tasks", "subagent_read"];
function done(mode, stages, reason, confidence, acceptance, acceptanceNote, extraTools) {
  return {
    mode,
    stages,
    acceptance,
    acceptanceNote,
    confidence,
    reason,
    basis: "rules",
    ...extraTools && extraTools.length > 0 ? { extraTools: [...extraTools] } : {}
  };
}
var SOUL_MODE_LABEL = {
  companion: "\u5BD2\u6684",
  delegate: "\u4EE3\u52B3",
  quest: "\u6C42\u7D22",
  reflect: "\u81EA\u7701"
};
function shortExplain(decision) {
  const label = SOUL_MODE_LABEL[decision.mode] ?? decision.mode;
  if (decision.stages.length === 0)
    return `${label} \xB7 \u4E0D\u6539\u52A8\u5DE5\u5177\u9762`;
  return `${label} \xB7 \u5F00 ${decision.stages.length} \u8DEF`;
}
function explain(decision) {
  if (decision.stages.length === 0) {
    return `\u3010${decision.mode}\u3011${decision.reason}\uFF08\u4E0D\u52A8\u5668\uFF09`;
  }
  const views = new Map(stageViews().map((v) => [v.id, v]));
  const lines = decision.stages.map((id) => {
    const view = views.get(id);
    if (!view)
      return `\xB7 ${id}`;
    return `\xB7 ${view.name}\uFF08${view.toolCount} \u628A\uFF09\uFF1A${view.when}`;
  });
  return [
    `\u3010${decision.mode}\u3011${decision.reason}`,
    `\u5F00\u8FD9\u51E0\u8DEF\uFF1A`,
    ...lines,
    `\u9A8C\u6536\uFF1A${decision.acceptance ?? "\uFF08\u672A\u5B9A\uFF09"}${decision.acceptance ? "" : " \u2014\u2014 " + decision.acceptanceNote}`
  ].join("\n");
}

// packages/core/dist/soul/verify.js
var ARTIFACT_TRACES = [
  { match: /表格/, traces: [".xlsx", ".csv", "\u8868\u5934", "|"], label: "\u7ED3\u679C\u91CC\u51FA\u73B0\u8868\u683C\u5F62\u6001" },
  { match: /文档/, traces: [".docx", ".md", "#"], label: "\u7ED3\u679C\u91CC\u51FA\u73B0\u6587\u6863\u5F62\u6001" },
  { match: /PDF/i, traces: [".pdf"], label: "\u7ED3\u679C\u91CC\u51FA\u73B0 PDF \u8DEF\u5F84" },
  { match: /JSON/i, traces: [".json", "{", "["], label: "\u7ED3\u679C\u91CC\u51FA\u73B0 JSON \u5F62\u6001" },
  { match: /图片/, traces: [".png", ".jpg", ".jpeg", "\u622A\u56FE"], label: "\u7ED3\u679C\u91CC\u51FA\u73B0\u56FE\u7247" },
  { match: /可运行/, traces: [".py", ".ts", ".js", ".sh", "\u8FD0\u884C"], label: "\u7ED3\u679C\u91CC\u51FA\u73B0\u53EF\u8FD0\u884C\u6587\u4EF6" }
];
var COVERAGE_WORDS = ["\u5168\u90E8", "\u6240\u6709", "\u6BCF\u4E2A", "\u5B8C\u6574", "\u8986\u76D6"];
function verify(input) {
  const acceptance = (input.acceptance ?? "").trim();
  const result = (input.result ?? "").trim();
  if (!acceptance) {
    return {
      ok: null,
      checks: [],
      note: "\u6CA1\u6709\u9A8C\u6536\u6807\u51C6\uFF0C\u6211\u65E0\u6CD5\u5224\u65AD\u591F\u4E0D\u591F\uFF1B\u8FD9\u4E0D\u7B97\u901A\u8FC7\uFF0C\u4E5F\u4E0D\u7B97\u5931\u8D25\u3002"
    };
  }
  const checks = [];
  checks.push({
    check: "\u7ED3\u679C\u975E\u7A7A",
    ok: result.length > 0,
    evidence: result.length > 0 ? `\u7ED3\u679C ${result.length} \u5B57` : "\u7ED3\u679C\u4E3A\u7A7A"
  });
  if (result.length > 0) {
    for (const rule of ARTIFACT_TRACES) {
      if (!rule.match.test(acceptance))
        continue;
      const hit2 = rule.traces.find((t) => result.includes(t));
      checks.push({
        check: rule.label,
        ok: Boolean(hit2),
        evidence: hit2 ? `\u547D\u4E2D\u300C${hit2}\u300D` : `\u672A\u89C1 ${rule.traces.join(" / ")}`
      });
    }
    const mentionsFile = /文件|导出|落成|保存|生成/.test(acceptance);
    if (mentionsFile) {
      const pathHit = /[A-Za-z]:\\|\/[\w.-]+\/|\.\w{2,5}\b/.test(result);
      checks.push({
        check: "\u6709\u843D\u5730\u6587\u4EF6\u8DEF\u5F84",
        ok: pathHit,
        evidence: pathHit ? "\u7ED3\u679C\u91CC\u51FA\u73B0\u8DEF\u5F84\u6216\u6269\u5C55\u540D" : "\u7ED3\u679C\u91CC\u6CA1\u6709\u53EF\u5B9A\u4F4D\u7684\u6587\u4EF6"
      });
    }
    const needsCoverage = COVERAGE_WORDS.some((w) => acceptance.includes(w));
    if (needsCoverage) {
      const numHit = /\d+\s*(条|项|行|个|页)/.test(result);
      const allHit = COVERAGE_WORDS.some((w) => result.includes(w));
      checks.push({
        check: "\u8986\u76D6\u5168\u90E8\u800C\u4E0D\u662F\u62BD\u6837",
        ok: numHit || allHit,
        evidence: numHit ? "\u7ED3\u679C\u91CC\u62A5\u4E86\u6761\u6570" : allHit ? "\u7ED3\u679C\u91CC\u58F0\u660E\u8986\u76D6\u5168\u90E8" : "\u7ED3\u679C\u91CC\u770B\u4E0D\u51FA\u8986\u76D6\u8303\u56F4"
      });
    }
  }
  const failed2 = checks.filter((c) => !c.ok);
  const ok2 = failed2.length === 0;
  return {
    ok: ok2,
    checks,
    note: ok2 ? `\u5BF9\u7740 ${checks.length} \u6761\u9A8C\u6536\u6807\u51C6\u6838\u8FC7\uFF0C\u90FD\u6EE1\u8DB3\u3002` : `\u6709 ${failed2.length} \u6761\u6CA1\u6EE1\u8DB3\uFF1A${failed2.map((c) => c.check).join("\u3001")}\u3002`
  };
}

// packages/core/dist/soul/praxis.js
var ChxError = class extends Error {
  constructor(message) {
    super(message);
    this.name = "ChxError";
  }
};
var CHX_ATOMS = ["has", "can", "is", "lives", "happens"];
var LITERALS = {
  true: true,
  false: false,
  unknown: null
};
var TOKEN = /\s*([^\s(),]+|[(),])/y;
function tokenize2(expr) {
  const out = [];
  const s = String(expr ?? "");
  let pos = 0;
  while (pos < s.length) {
    TOKEN.lastIndex = pos;
    const m = TOKEN.exec(s);
    if (!m) {
      if (!s.slice(pos).trim())
        break;
      throw new ChxError("\u4E0D\u8BA4\u8BC6\u7684\u7B26\u53F7\uFF1A" + JSON.stringify(s.slice(pos, pos + 12)));
    }
    out.push(m[1]);
    pos = TOKEN.lastIndex;
  }
  return out;
}
var Parser = class {
  toks;
  i = 0;
  constructor(toks) {
    this.toks = toks;
  }
  peek() {
    return this.toks[this.i];
  }
  take() {
    const t = this.toks[this.i];
    if (t === void 0)
      throw new ChxError("\u8868\u8FBE\u5F0F\u4E0D\u5B8C\u6574");
    this.i += 1;
    return t;
  }
  expect(want) {
    const t = this.take();
    if (t !== want)
      throw new ChxError(`\u671F\u671B ${want}\uFF0C\u5F97\u5230 ${t}`);
  }
  parse() {
    const node = this.expr();
    if (this.peek() !== void 0)
      throw new ChxError("\u591A\u4F59\u7684\u5185\u5BB9\uFF1A" + this.peek());
    return node;
  }
  expr() {
    const t = this.take();
    if (t in LITERALS)
      return { k: "lit", v: LITERALS[t] };
    if (t === "not" || t === "and" || t === "or" || t === "if") {
      this.expect("(");
      const args = [];
      if (this.peek() !== ")") {
        args.push(this.expr());
        while (this.peek() === ",") {
          this.take();
          args.push(this.expr());
        }
      }
      this.expect(")");
      const need = t === "not" ? 1 : t === "if" ? 3 : 2;
      if (args.length !== need)
        throw new ChxError(`${t} \u9700\u8981 ${need} \u4E2A\u53C2\u6570`);
      if (t === "not")
        return { k: "not", a: args[0] };
      if (t === "if")
        return { k: "if", c: args[0], a: args[1], b: args[2] };
      return { k: t, a: args[0], b: args[1] };
    }
    if (/^[A-Za-z_][A-Za-z_0-9]*$/.test(t) && this.peek() === "(") {
      this.take();
      const args = [];
      if (this.peek() !== ")") {
        args.push(this.atom());
        while (this.peek() === ",") {
          this.take();
          args.push(this.atom());
        }
      }
      this.expect(")");
      if (!CHX_ATOMS.includes(t)) {
        throw new ChxError("\u4E0D\u5141\u8BB8\u7684\u8C13\u8BCD\uFF1A" + t);
      }
      if (args.length !== 2)
        throw new ChxError(`${t} \u9700\u8981 2 \u4E2A\u53C2\u6570`);
      return { k: "atom", name: t, args };
    }
    throw new ChxError("\u4E0D\u8BA4\u8BC6\u7684\u8868\u8FBE\u5F0F\uFF1A" + t);
  }
  atom() {
    const t = this.take();
    if (/^[(),]+$/.test(t))
      throw new ChxError("\u53C2\u6570\u4E0D\u80FD\u662F\u5206\u9694\u7B26\uFF1A" + t);
    if (t.includes(".") || t.includes("__"))
      throw new ChxError("\u53C2\u6570\u4E0D\u80FD\u542B\u5C5E\u6027\u8BBF\u95EE\u7B26\uFF1A" + t);
    return t;
  }
};
function parseChx(expr) {
  return new Parser(tokenize2(expr)).parse();
}
function norm(s) {
  return String(s ?? "").replace(/\s+/g, "");
}
function evalChx(node, features, subject) {
  switch (node.k) {
    case "lit":
      return node.v;
    case "atom": {
      const args = node.args.map((a) => a === "subject" ? subject ?? "subject" : a);
      const key = norm(`${node.name}(${args.join(",")})`);
      const v = features[key];
      return v === void 0 ? null : v;
    }
    case "not": {
      const v = evalChx(node.a, features, subject);
      return v === null ? null : !v;
    }
    case "and": {
      const a = evalChx(node.a, features, subject);
      const b = evalChx(node.b, features, subject);
      if (a === false || b === false)
        return false;
      return a === null || b === null ? null : true;
    }
    case "or": {
      const a = evalChx(node.a, features, subject);
      const b = evalChx(node.b, features, subject);
      if (a === true || b === true)
        return true;
      return a === null || b === null ? null : false;
    }
    case "if": {
      const c = evalChx(node.c, features, subject);
      if (c === null)
        return null;
      return c ? evalChx(node.a, features, subject) : evalChx(node.b, features, subject);
    }
  }
}
var SELF_SOURCE = /(her_?self|her_?own|her_?fact|her_?belief|initial|chuya|chuyа|self|own|初芽|她自己|自己的事实|自己的信念|自证)/i;
var SOURCE_RANK = {
  user_asserted: 3,
  // 用户亲手给的观测
  external_observation: 3,
  // 宿主从外部观测注入
  external_api: 2,
  // 从外部接口取的（可能过期／错）
  derived: 1,
  // 从别的东西推出来的，弱
  "": 1
  // 没声明：收，但不能单独把规则升到 verified
};
function cardGate(card) {
  if (!card || typeof card !== "object")
    return { ok: false, why: "\u4E0D\u662F\u4E00\u5F20\u5361", rank: 0 };
  const src = String(card.source ?? "").trim();
  if (src && SELF_SOURCE.test(src)) {
    return { ok: false, why: `\u5361\u6E90\u81EA\u5979\u81EA\u5DF1\uFF08${src}\uFF09\uFF0C\u81EA\u8BC1\u4E0D\u7B97\u9A8C\u8BC1`, rank: 0 };
  }
  if (card.expected !== true && card.expected !== false) {
    return { ok: false, why: "\u5361\u4E0A\u6CA1\u6709\u5E03\u5C14 expected\uFF0C\u6CA1\u6CD5\u5F53\u88C1\u5224", rank: 0 };
  }
  if (!card.features || typeof card.features !== "object" || !Object.keys(card.features).length) {
    return { ok: false, why: "\u5361\u4E0A\u6CA1\u6709 features\uFF0C\u89C4\u5219\u65E0\u4ECE\u6C42\u503C", rank: 0 };
  }
  const rank = SOURCE_RANK[src.toLowerCase()] ?? 1;
  return { ok: true, why: "", rank };
}
var MAX_CARDS = 64;
var GAIN_VERIFIED = 0.15;
var GAIN_PARTIAL = 0.02;
var PENALTY_REFUTED = 0.3;
var RULE_START = 0.35;
var MIN_REACH = 0.1;
var MIN_JUDGED_ABS = 2;
var PRIOR_HIT = 1;
var PRIOR_MISS = 1;
var RULE_MIN = 0.02;
var RULE_MAX = 0.98;
function ruleKey(expr) {
  return String(expr ?? "").replace(/\s+/g, "");
}
function sourceWeightOf(ranks, used) {
  if (!used.length)
    return 0;
  const sum = used.reduce((acc, id) => acc + (ranks.get(id) ?? 1), 0);
  return Math.min(1, sum / (3 * used.length) + 0.34);
}
function runPraxis(opts) {
  const cards = (opts.cards ?? []).slice(0, MAX_CARDS);
  const rejected = [];
  const usable = [];
  const ranks = /* @__PURE__ */ new Map();
  for (const c of cards) {
    const g = cardGate(c);
    if (!g.ok) {
      rejected.push({ id: c?.id ?? null, why: g.why });
      continue;
    }
    usable.push(c);
    ranks.set(String(c.id), g.rank);
  }
  const ledger = { ...opts.ledger ?? {} };
  const results = [];
  for (const h of opts.hypotheses ?? []) {
    const expr = typeof h === "string" ? h : h.expr;
    const why = typeof h === "string" ? "" : h.why ?? "";
    if (!expr)
      continue;
    const key = ruleKey(expr);
    const priorRow = ledger[key];
    const layer = typeof h === "string" ? void 0 : h.layer;
    const scoped = layer ? usable.filter((c) => c.layer === layer) : usable;
    if (layer && !scoped.length)
      continue;
    const r = {
      expr,
      why,
      syntaxOk: false,
      semanticVerified: false,
      verdict: "unavailable",
      verified: 0,
      refuted: 0,
      unavailableCount: 0,
      trainVerified: 0,
      trainRefuted: 0,
      holdoutVerified: 0,
      holdoutRefuted: 0,
      evidence: [],
      counterexamples: [],
      note: "",
      sourceWeight: 0,
      prior: priorRow ? priorRow.confidence : RULE_START,
      refutedBefore: !!priorRow && priorRow.refuted > 0,
      reach: 0,
      accuracy: 0,
      strength: 0,
      score: 0,
      minJudged: MIN_JUDGED_ABS,
      applicable: false
    };
    let node;
    try {
      node = parseChx(expr);
      r.syntaxOk = true;
    } catch (err) {
      r.note = err instanceof Error ? err.message : String(err);
      results.push(r);
      continue;
    }
    if (!usable.length) {
      r.note = "\u6CA1\u6709\u53EF\u7528\u7684\u5916\u751F\u573A\u666F\u5361\uFF0C\u4E0D\u80FD\u5224\u5B9A";
      results.push(r);
      continue;
    }
    for (const c of scoped) {
      const pred = evalChx(node, c.features ?? {}, c.subject);
      if (pred === null) {
        r.unavailableCount += 1;
        continue;
      }
      const hold = !!c.holdout;
      if (pred === c.expected) {
        r.verified += 1;
        if (hold)
          r.holdoutVerified += 1;
        else
          r.trainVerified += 1;
        r.evidence.push(String(c.id));
      } else {
        r.refuted += 1;
        if (hold)
          r.holdoutRefuted += 1;
        else
          r.trainRefuted += 1;
        r.counterexamples.push(String(c.id));
      }
    }
    if (r.refuted > 0) {
      r.verdict = "refuted";
      r.note = "\u6709\u53CD\u4F8B\uFF1A" + r.counterexamples.slice(0, 5).join(",");
    } else if (r.verified > 0 && r.unavailableCount === 0) {
      if (r.holdoutVerified > 0) {
        r.verdict = "verified";
        r.note = "\u8BAD\u7EC3\u4E0E\u7559\u51FA\u6837\u672C\u90FD\u901A\u8FC7";
      } else {
        r.verdict = "partial";
        r.note = "\u53EA\u5728\u89C1\u8FC7\u7684\u60C5\u51B5\u4E0A\u901A\u8FC7\uFF0C\u6CA1\u6709\u7559\u51FA\u6837\u672C\uFF0C\u4E0D\u8BB8\u8BF4\u300C\u5BF9\u300D";
      }
    } else if (r.verified > 0) {
      r.verdict = "partial";
      r.note = "\u6709\u8986\u76D6\u4E0D\u5230\u7684\u60C5\u51B5\uFF0C\u4E0D\u80FD\u8BF4\u300C\u5BF9\u300D";
    } else {
      r.verdict = "unavailable";
      r.note = "\u6CA1\u6709\u4EFB\u4F55\u53EF\u7528\u89C2\u6D4B";
    }
    r.semanticVerified = r.verdict === "verified";
    r.sourceWeight = sourceWeightOf(ranks, [...r.evidence, ...r.counterexamples]);
    const row = priorRow ? { ...priorRow, evidence: [...priorRow.evidence], counterexamples: [...priorRow.counterexamples] } : {
      expr,
      why,
      trials: 0,
      verified: 0,
      refuted: 0,
      partial: 0,
      unavailable: 0,
      confidence: RULE_START,
      lastVerdict: "",
      evidence: [],
      counterexamples: []
    };
    row.trials += 1;
    row[r.verdict] += 1;
    row.lastVerdict = r.verdict;
    if (why)
      row.why = why;
    for (const id of r.evidence)
      if (!row.evidence.includes(id))
        row.evidence.push(id);
    for (const id of r.counterexamples)
      if (!row.counterexamples.includes(id))
        row.counterexamples.push(id);
    row.evidence = row.evidence.slice(-20);
    row.counterexamples = row.counterexamples.slice(-20);
    if (r.verdict === "verified")
      row.confidence += GAIN_VERIFIED * r.sourceWeight;
    else if (r.verdict === "partial")
      row.confidence += GAIN_PARTIAL;
    else if (r.verdict === "refuted")
      row.confidence -= PENALTY_REFUTED;
    row.confidence = Math.round(Math.max(RULE_MIN, Math.min(RULE_MAX, row.confidence)) * 1e4) / 1e4;
    ledger[key] = row;
    const judged = r.verified + r.refuted;
    const total = scoped.length;
    r.reach = total ? judged / total : 0;
    r.accuracy = judged ? r.verified / judged : 0;
    r.strength = (r.verified + PRIOR_HIT) / (judged + PRIOR_HIT + PRIOR_MISS);
    r.score = r.strength * (0.5 + 0.5 * r.reach);
    r.minJudged = Math.max(MIN_JUDGED_ABS, Math.ceil(MIN_REACH * total));
    r.applicable = judged >= r.minJudged;
    results.push(r);
  }
  results.sort((a, b) => Number(b.applicable) - Number(a.applicable) || b.score - a.score || b.reach - a.reach || b.prior - a.prior || a.counterexamples.length - b.counterexamples.length);
  return { results, rejected, ledger };
}
function praxisDirective(out) {
  const usable = out.results.filter((r) => r.verdict !== "unavailable");
  if (!usable.length)
    return "";
  const lines = ["\u3010\u5B9E\u8DF5\u3011\u8FD9\u4E00\u8F6E\u6709\u5916\u751F\u573A\u666F\u5361\uFF0C\u5224\u5B9A\u7531\u89E3\u91CA\u5668\u7ED9\u51FA\uFF0C\u4E0D\u7531\u53D9\u8FF0\u51B3\u5B9A\uFF1A"];
  for (const r of usable.slice(0, 4)) {
    const tag = r.verdict === "verified" ? "\u5728\u5BF9\u4E0A\u7684\u5361\u4E0A\u6210\u7ACB" : r.verdict === "refuted" ? "\u88AB\u53CD\u4F8B\u6253\u6389" : "\u53EA\u5BF9\u4E0A\u4E00\u90E8\u5206";
    lines.push(`\xB7 ${r.expr} \u2192 ${tag}\uFF08\u901A\u8FC7 ${r.evidence.length} \u5F20\uFF0C\u53CD\u4F8B ${r.counterexamples.length} \u5F20\uFF09`);
  }
  const dead = out.results.filter((r) => r.verdict === "refuted").length;
  lines.push("\xB7 \u8BF4\u7ED3\u8BBA\u65F6\u5FC5\u987B\u5E26\u53E3\u5F84\uFF1A\u8FD9\u4E0D\u662F\u300C\u73B0\u5B9E\u6052\u771F\u300D\uFF0C\u662F\u300C\u5728\u8FD9\u4E9B\u5361\u4E0A\u6210\u7ACB\u300D\u3002");
  if (dead)
    lines.push(`\xB7 \u6709 ${dead} \u6761\u89C4\u5219\u88AB\u53CD\u4F8B\u6253\u6389\uFF0C\u4E0D\u8981\u518D\u62FF\u5B83\u5F53\u4F9D\u636E\u3002`);
  if (out.rejected.length) {
    lines.push(`\xB7 \u6709 ${out.rejected.length} \u5F20\u5361\u56E0\u6765\u6E90\u662F\u5979\u81EA\u5DF1\u800C\u88AB\u62D2\u6536\u2014\u2014\u81EA\u8BC1\u4E0D\u7B97\u9A8C\u8BC1\u3002`);
  }
  return lines.join("\n");
}

// packages/core/dist/soul/sources.js
function extractSources(text) {
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  const re = /https?:\/\/[^\s<>"'）)】\]，。；、]+/gi;
  for (const match of String(text ?? "").matchAll(re)) {
    const url = match[0].replace(/[.,;:!?]+$/, "");
    if (url.length < 10)
      continue;
    if (seen.has(url))
      continue;
    seen.add(url);
    out.push(url);
  }
  return out;
}
function domainOf(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}
var REPORTED = [
  "\u636E\u8BF4",
  "\u542C\u8BF4",
  "\u6839\u636E",
  "\u636E\u62A5\u9053",
  "\u5B98\u65B9\u79F0",
  "\u9875\u9762\u663E\u793A",
  "\u6587\u6863\u8BF4",
  "\u8D44\u6599\u663E\u793A",
  "\u7F51\u4E0A\u8BF4",
  "\u6709\u4EBA\u8BA4\u4E3A",
  "\u4E00\u79CD\u8BF4\u6CD5",
  "\u88AB\u79F0\u4E3A",
  "\u58F0\u79F0"
];
var HEDGED = [
  "\u672A\u6838\u5B9E",
  "\u65E0\u6CD5\u786E\u8BA4",
  "\u5F85\u6838\u5B9E",
  "\u5C1A\u672A\u6838\u5B9E",
  "\u6CA1\u6709\u6838\u5B9E",
  "\u672A\u9A8C\u8BC1",
  "\u65E0\u6CD5\u9A8C\u8BC1",
  "\u4E0D\u786E\u5B9A",
  "\u4EC5\u4F9B\u53C2\u8003",
  "\u8F6C\u8FF0",
  "\u5355\u4E00\u6765\u6E90"
];
var NOT_FOUND = [
  "\u67E5\u4E0D\u5230",
  "\u6CA1\u6709\u627E\u5230",
  "\u6CA1\u627E\u5230",
  "\u65E0\u6CD5\u627E\u5230",
  "\u641C\u4E0D\u5230",
  "\u6CA1\u6709\u67E5\u5230",
  "\u672A\u627E\u5230"
];
function needsSourceCheck(mode, stages) {
  return mode === "quest" && (stages ?? []).includes("research");
}
function verifySources(input) {
  const text = String(input.text ?? "").trim();
  if (input.mode !== void 0 && !needsSourceCheck(input.mode, input.stages)) {
    return { ok: null, checks: [], note: "\u8FD9\u4E00\u8F6E\u4E0D\u662F\u6C42\u7D22\uFF0C\u6CA1\u6709\u6765\u6E90\u53EF\u6838\u3002", sources: [], domains: 0 };
  }
  if (!text) {
    return { ok: false, checks: [{ check: "\u6B63\u6587\u975E\u7A7A", ok: false, evidence: "\u6B63\u6587\u4E3A\u7A7A" }], note: "\u6C42\u7D22\u8F6E\u6CA1\u6709\u8F93\u51FA\u4EFB\u4F55\u5185\u5BB9\u3002", sources: [], domains: 0 };
  }
  const sources = extractSources(text);
  const domains = new Set(sources.map(domainOf).filter(Boolean)).size;
  const reported = REPORTED.some((word) => text.includes(word));
  const hedged = HEDGED.some((word) => text.includes(word));
  const notFound = NOT_FOUND.some((word) => text.includes(word));
  if (notFound && sources.length === 0) {
    return {
      ok: null,
      checks: [{ check: "\u67E5\u4E0D\u5230\u65F6\u5982\u5B9E\u8BF4\u660E", ok: true, evidence: "\u6B63\u6587\u660E\u786E\u8868\u793A\u6CA1\u67E5\u5230\uFF0C\u4E14\u6CA1\u6709\u7F16\u9020\u6765\u6E90" }],
      note: "\u5979\u660E\u8BF4\u67E5\u4E0D\u5230 \u2014\u2014 \u8FD9\u4E0D\u7B97\u5931\u8D25\uFF0C\u4F46\u4E5F\u4E0D\u7B97\u67E5\u5230\u3002",
      sources,
      domains: 0
    };
  }
  const checks = [];
  checks.push({
    check: "\u7ED9\u4E86\u53EF\u6838\u9A8C\u7684\u6765\u6E90",
    ok: sources.length > 0,
    evidence: sources.length > 0 ? `\u5F15\u7528 ${sources.length} \u6761\u94FE\u63A5\uFF08${domains} \u4E2A\u57DF\u540D\uFF09` : "\u6B63\u6587\u91CC\u6CA1\u6709\u4EFB\u4F55 http(s) \u94FE\u63A5"
  });
  if (sources.length > 0) {
    checks.push({
      check: "\u6765\u6E90\u4E0D\u662F\u540C\u4E00\u4E2A",
      ok: domains > 1 || sources.length === 1,
      evidence: domains > 1 ? `${domains} \u4E2A\u4E0D\u540C\u57DF\u540D` : sources.length === 1 ? "\u53EA\u5F15\u7528\u4E86\u4E00\u4E2A\u6765\u6E90\uFF08\u5355\u6E90\uFF0C\u662F\u5426\u8DB3\u591F\u7531\u4F60\u5224\u65AD\uFF09" : `${sources.length} \u6761\u94FE\u63A5\u90FD\u6307\u5411 ${[...new Set(sources.map(domainOf))].join("/")}\uFF0C\u4E0D\u7B97\u591A\u6E90\u4E00\u81F4`
    });
  }
  if (reported) {
    checks.push({
      check: "\u5206\u6E05\u300C\u9875\u9762\u8FD9\u4E48\u8BF4\u300D\u4E0E\u300C\u5DF2\u6838\u9A8C\u300D",
      ok: hedged,
      evidence: hedged ? "\u8F6C\u8FF0\u5904\u5E26\u4E86\u300C\u672A\u6838\u5B9E\u300D\u7C7B\u9650\u5B9A" : "\u5728\u8F6C\u8FF0\u9875\u9762\u8BF4\u6CD5\uFF0C\u4F46\u6CA1\u6709\u6807\u6CE8\u672A\u7ECF\u6838\u5B9E"
    });
  }
  const failed2 = checks.filter((check) => !check.ok);
  return {
    ok: failed2.length === 0,
    checks,
    note: failed2.length === 0 ? `\u5BF9\u7740 ${checks.length} \u6761\u6765\u6E90\u8981\u6C42\u6838\u8FC7\uFF0C\u90FD\u6EE1\u8DB3\u3002` : `\u6709 ${failed2.length} \u6761\u6CA1\u6EE1\u8DB3\uFF1A${failed2.map((c) => c.check).join("\u3001")}\u3002`,
    sources,
    domains
  };
}

// packages/core/dist/soul/plan.js
function shouldNarrow(decision) {
  return decision.mode === "delegate" || decision.mode === "quest";
}
function blockedBySoul(decision) {
  if (!shouldNarrow(decision))
    return null;
  const blocked = new Set(blockedToolNames(decision));
  for (const name of decision.extraTools ?? [])
    blocked.delete(name);
  return blocked;
}
function blockedToolNames(decision) {
  const open = new Set(decision.stages);
  const names = /* @__PURE__ */ new Set();
  for (const stage of LOOP_STAGE_CATALOG) {
    if (open.has(stage.id))
      continue;
    for (const tool of stage.tools)
      names.add(tool);
  }
  return [...names].sort();
}

// packages/core/dist/soul/quest.js
var PREDICATE_HEAD = /^[飞跑叫游亮湿热冷大小高长跳唱吃喝睡哭笑走来看去有在是不没很太说想要能会可敢该让把被给对为用从向往到]/;
function worthQuerying(term) {
  const t = (term ?? "").trim();
  if (t.length < 2 || t.length > 8)
    return false;
  if (/^[你我他她它们的了着过吗呢吧啊呀哦很太都就才也还又再没不]+$/.test(t))
    return false;
  if (/(喜欢这|这两句|那两句|这句|那句|是啊|对吧|是吧|好吧|算了)/.test(t))
    return false;
  if (t.length <= 3 && PREDICATE_HEAD.test(t))
    return false;
  return true;
}
var ADJECTIVAL = /* @__PURE__ */ new Set([
  "\u6F02\u4EAE",
  "\u597D\u770B",
  "\u7F8E\u4E3D",
  "\u91CD\u8981",
  "\u5371\u9669",
  "\u5BD2\u51B7",
  "\u708E\u70ED",
  "\u5B89\u9759",
  "\u70ED\u95F9",
  "\u5F00\u5FC3",
  "\u96BE\u8FC7",
  "\u7740\u6025",
  "\u7D27\u5F20",
  "\u5947\u602A",
  "\u590D\u6742",
  "\u7B80\u5355",
  "\u5BB9\u6613",
  "\u56F0\u96BE",
  "\u5E72\u51C0",
  "\u597D\u5403",
  "\u597D\u559D",
  "\u597D\u73A9",
  "\u6709\u610F\u601D",
  "\u65E0\u804A"
]);
function preferSource(question) {
  const q = question ?? "";
  if (/(为什么|怎么会|如何|怎么|你觉得|应该|建议|有没有可能)/.test(q))
    return "llm";
  return "web";
}
function planQueries(gaps, limit = 6) {
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  const push = (term, question, origin, priority) => {
    const t = (term ?? "").trim();
    if (!t || seen.has(t))
      return;
    if (!worthQuerying(t) || ADJECTIVAL.has(t))
      return;
    seen.add(t);
    out.push({
      term: t,
      question: question || `${t}\u662F\u4EC0\u4E48`,
      hint: hintFor(t, question),
      prefer: preferSource(question),
      origin,
      priority
    });
  };
  for (const item of gaps.unknown_terms ?? []) {
    push(item.term, `${item.term}\u662F\u4EC0\u4E48`, "unknown_term", 0.6 + Math.min(0.3, (item.count ?? 1) * 0.05));
  }
  for (const item of gaps.quest_questions ?? []) {
    if (item.status && item.status !== "pending" && item.status !== "waiting")
      continue;
    const term = termOf(item.question ?? "");
    push(term, item.question ?? "", "quest_question", item.priority ?? 0.7);
  }
  for (const item of gaps.self_wants ?? []) {
    const term = termOf(item.question ?? "");
    push(term, item.question ?? "", "self_want", 0.5 + Math.min(0.2, (item.attempts ?? 0) * 0.05));
  }
  for (const item of gaps.unverified_beliefs ?? []) {
    const claim = (item.claim ?? "").trim();
    const term = (item.subject ?? "").trim();
    if (!term || seen.has(term))
      continue;
    if (!worthQuerying(term) || ADJECTIVAL.has(term))
      continue;
    seen.add(term);
    out.push({
      term,
      question: claim || `${term}\u662F\u4EC0\u4E48`,
      hint: `\u95EE\u7528\u6237\uFF1A${claim || term}\u8FD9\u4E2A\u8BF4\u6CD5\u5BF9\u4E0D\u5BF9\uFF08\u662F\u300C${item.source || "\u67D0\u5904"}\u300D\u8BF4\u7684\uFF0C\u6CA1\u4EBA\u66FF\u5B83\u4F5C\u4FDD\uFF09`,
      prefer: "llm",
      origin: "unverified_belief",
      // 比前三条都高：她手上有一条可能错的说法比"完全不知道"更危险——
      // 不知道就不会乱用，错信了会拿去推。
      priority: 0.9,
      askUser: true,
      beliefId: item.belief_id,
      heardFrom: item.source
    });
  }
  out.sort((a, b) => b.priority - a.priority || a.term.localeCompare(b.term));
  return out.slice(0, limit);
}
function termOf(question) {
  const q = (question ?? "").trim();
  if (!q)
    return "";
  const m0 = q.match(/^[「『"']?([^\s，。？?！!、；;：:「」『』"']{2,10})[」』"']?\s*(会不会|能不能|该不该|要不要|有没有|是不是)/);
  if (m0)
    return m0[1];
  const m = q.match(/^[「『"']?([^\s，。？?！!、；;：:「」『』"']{2,10})[」』"']?\s*(是什么|为什么|怎么样|有什么用|从哪里来|是什么样)/);
  if (m)
    return m[1];
  const m1 = q.match(/^[「『"']?([^\s，。？?！!、；;：:「」『』"']{2,8})[」』"']?\s*(?:会|能|要|想|是|有|在|喜欢|吃|喝|需要|害怕|记得)[^\s，。？?！!、；;：:]{0,8}\s*(?:吗|呢|？|\?)/);
  if (m1)
    return m1[1];
  const m2 = q.match(/([^\s，。？?！!、；;：:]{2,8})(是什么|为什么|有什么用)$/);
  if (m2)
    return m2[1];
  const cleaned = q.replace(/(会不会|能不能|该不该|要不要|有没有|是不是)/g, "").replace(/(是什么|为什么|怎么样|有什么用|从哪里来|吗|呢|？|\?)/g, "").trim();
  return cleaned.length >= 2 && cleaned.length <= 8 ? cleaned : "";
}
function hintFor(term, question) {
  if (!question)
    return `${term} \u662F\u4EC0\u4E48`;
  if (question.includes("\u4E3A\u4EC0\u4E48"))
    return `${term} \u4E3A\u4EC0\u4E48\u4F1A\u8FD9\u6837\uFF08\u8981\u539F\u56E0\uFF0C\u4E0D\u8981\u540C\u4E49\u6539\u5199\uFF09`;
  if (question.includes("\u6709\u4EC0\u4E48\u7528"))
    return `${term} \u6709\u4EC0\u4E48\u7528`;
  if (question.includes("\u4ECE\u54EA\u91CC\u6765"))
    return `${term} \u7684\u6765\u6E90`;
  if (question.includes("\u4F1A\u4E0D\u4F1A") || question.includes("\u80FD\u4E0D\u80FD"))
    return `${term} \u80FD\u4E0D\u80FD\u8FD9\u6837`;
  return `${term} \u662F\u4EC0\u4E48`;
}
function questEntryTerms(planned, message) {
  const fromPlan = planned.map((term) => (term ?? "").trim()).filter(Boolean);
  if (fromPlan.length > 0)
    return fromPlan;
  const own = termOf(message);
  return own && worthQuerying(own) ? [own] : [];
}
function shouldQuest(decision, answeredFromMemory) {
  if (answeredFromMemory)
    return false;
  if (!decision)
    return false;
  return decision.mode === "quest";
}
function questDirective(queries) {
  const rules = [
    "\u8981\u6C42\uFF1A",
    "\xB7 \u5148\u67E5\u518D\u7B54\uFF1A\u7528 web_search / web_fetch \u627E\u5230\u53EF\u6838\u9A8C\u7684\u6765\u6E90\uFF0C\u4E0D\u8981\u51ED\u8BB0\u5FC6\u8865\u5168\u3002",
    "\xB7 \u67E5\u4E0D\u5230\u3001\u6216\u9700\u8981\u53E6\u4E00\u79CD\u7406\u89E3\u65F6\uFF0C\u53EF\u4EE5\u95EE\u6A21\u578B\uFF1Adelegate_research \u8D77\u4E00\u4E2A\u53EA\u8BFB\u5B50\u4EE3\u7406\uFF0C\u5B83\u6709\u81EA\u5DF1\u7684\u4E0A\u4E0B\u6587\u4E0E\u63A8\u7406\u3002",
    "  \u5B83\u7ED9\u7684\u662F\u300C\u53E6\u4E00\u4E2A\u6A21\u578B\u7684\u5224\u65AD\u300D\uFF0C\u4E0D\u662F\u6765\u6E90\u2014\u2014\u5F15\u7528\u65F6\u5FC5\u987B\u6807\u660E\u662F\u6A21\u578B\u8BF4\u6CD5\uFF0C\u4E0D\u80FD\u5F53\u6210\u5DF2\u6838\u9A8C\u4E8B\u5B9E\u3002",
    "\xB7 \u533A\u5206\u300C\u9875\u9762\u8FD9\u4E48\u8BF4\u300D\u4E0E\u300C\u5DF2\u6838\u9A8C\u300D\uFF1B\u6765\u6E90\u8981\u7ED9\u51FA\u6765\u3002",
    "\xB7 \u67E5\u4E0D\u5230\u5C31\u8BF4\u67E5\u4E0D\u5230\uFF0C\u4E0D\u8981\u7528\u4E00\u4E2A\u50CF\u6837\u7684\u7B54\u6848\u586B\u7A7A\u3002"
  ];
  const ask = queries.filter((q) => q.askUser);
  const look = queries.filter((q) => !q.askUser);
  if (queries.length === 0) {
    return [
      "\u3010\u6C42\u7D22\u3011\u8FD9\u4E00\u8F6E\u662F\u5728\u8865\u4E00\u4E2A\u77E5\u8BC6\u7F3A\u53E3\uFF0C\u4E0D\u662F\u95F2\u804A\u3002",
      "\u5148\u7528\u53EF\u68C0\u7D22\u7684\u624B\u6BB5\u628A\u4E8B\u5B9E\u67E5\u6E05\uFF0C\u518D\u56DE\u7B54\u3002",
      ...rules
    ].join("\n");
  }
  const parts = [];
  if (look.length > 0) {
    parts.push("\u3010\u6C42\u7D22\u3011\u8FD9\u4E00\u8F6E\u8981\u8865\u7684\u662F\u8FD9\u4E9B\u5177\u4F53\u7684\u77E5\u8BC6\u7F3A\u53E3\uFF1A");
    parts.push(...look.map((q, i) => `${i + 1}. ${q.hint}\uFF08\u539F\u95EE\uFF1A${q.question}\uFF09`));
    parts.push("");
    parts.push(...rules);
  }
  if (ask.length > 0) {
    parts.push("");
    parts.push("\u3010\u8BE5\u95EE\u4EBA\uFF0C\u4E0D\u8BE5\u53BB\u67E5\u3011\u5979\u5FC3\u91CC\u6709\u51E0\u6761\u300C\u542C\u6765\u7684\u8BF4\u6CD5\u300D\uFF0C\u6CA1\u4EBA\u66FF\u5B83\u4F5C\u4FDD\uFF1A");
    parts.push(...ask.map((q, i) => `${i + 1}. ${q.question}${q.heardFrom ? `\uFF08${q.heardFrom}\u8FD9\u4E48\u5199\uFF09` : ""}`));
    parts.push("");
    parts.push("\u8981\u6C42\uFF1A");
    parts.push("\xB7 \u8FD9\u51E0\u6761\u4E0D\u8981\u518D\u62FF web_search \u53BB\u300C\u9A8C\u8BC1\u300D\uFF1A\u540C\u4E00\u4E2A\u6E90\u67E5\u4E24\u904D\u8FD8\u662F\u540C\u4E00\u4E2A\u6E90\uFF0C\u4E0D\u540C\u6765\u6E90\u5E38\u5E38\u4E92\u76F8\u6284\uFF0C\u300C\u591A\u6E90\u4E00\u81F4\u300D\u4F1A\u628A\u6CA1\u4EBA\u6838\u8FC7\u7684\u8BDD\u81EA\u5DF1\u5347\u6210\u53EF\u4FE1\u3002");
    parts.push("\xB7 \u628A\u5979\u8BF4\u4E0D\u51C6\u7684\u90A3\u53E5\u539F\u8BDD\u6446\u51FA\u6765\uFF0C\u95EE\u7528\u6237\u300C\u662F\u4E0D\u662F\u8FD9\u6837\u300D\u3002");
    parts.push("\xB7 \u7528\u6237\u786E\u8BA4\u4E86\u624D\u7B97\u5979\u77E5\u9053\uFF1B\u7528\u6237\u8BF4\u4E0D\u5BF9\uFF0C\u5C31\u628A\u90A3\u6761\u6254\u6389\u5E76\u8BB0\u4F4F\u9519\u5728\u54EA\u3002");
  }
  return parts.join("\n");
}

// packages/core/dist/modelCapabilities.data.js
var NON_CHAT_MODEL_RE = /(embedding|rerank|re-?rank|moderation|tts|text-to-speech|speech|asr|whisper|transcrib|dall-?e|stable-?diffusion|sdxl|flux|midjourney|sora|imagen|image|video|audio)/i;
var VENDOR_CAPABILITIES = [
  {
    key: "openai",
    label: "OpenAI\uFF08GPT-5 / o \u7CFB\u5217\uFF09",
    context: 1e6,
    maxOut: 128e3,
    models: [
      { match: "^gpt[-_]?6[-_.]?astra$", thinking: true, efforts: ["minimal", "low", "medium", "high", "xhigh", "max"], endpoint: "responses" },
      { match: "^gpt[-_]?5\\.6[-_.]?cyber$", thinking: true, efforts: ["minimal", "low", "medium", "high", "xhigh", "max"], endpoint: "responses" },
      { match: "^gpt[-_]?5\\.5[-_.]?cyber$", thinking: true, efforts: ["minimal", "low", "medium", "high", "xhigh", "max"], endpoint: "responses" },
      { match: "^gpt[-_]?5\\.6[-_.]?sol$", thinking: true, efforts: ["minimal", "low", "medium", "high", "xhigh", "max"], endpoint: "responses" },
      { match: "^gpt[-_]?5\\.6[-_.]?terra$", thinking: true, efforts: ["minimal", "low", "medium", "high", "xhigh", "max"], endpoint: "responses" },
      { match: "^gpt[-_]?5\\.6[-_.]?luna$", thinking: true, efforts: ["minimal", "low", "medium", "high", "xhigh", "max"], endpoint: "responses" },
      { match: "^gpt[-_]?5\\.5[-_.]?pro$", thinking: true, efforts: ["minimal", "low", "medium", "high", "xhigh", "max"], endpoint: "responses" },
      { match: "^gpt[-_]?5\\.5$", thinking: true, efforts: ["minimal", "low", "medium", "high", "xhigh", "max"], endpoint: "responses" },
      { match: "^gpt[-_]?5\\.4[-_.]?pro$", thinking: true, efforts: ["minimal", "low", "medium", "high", "xhigh", "max"], endpoint: "responses" },
      { match: "^gpt[-_]?5\\.4[-_.]?mini$", thinking: true, efforts: ["minimal", "low", "medium", "high", "xhigh", "max"], endpoint: "responses" },
      { match: "^gpt[-_]?5\\.4[-_.]?nano$", thinking: true, efforts: ["minimal", "low", "medium", "high", "xhigh", "max"], endpoint: "responses" },
      { match: "^gpt[-_]?5\\.4$", thinking: true, efforts: ["minimal", "low", "medium", "high", "xhigh", "max"], endpoint: "responses" },
      { match: "^gpt[-_]?5\\.3[-_.]?codex$", thinking: true, efforts: ["minimal", "low", "medium", "high", "xhigh", "max"], endpoint: "responses" },
      { match: "^gpt[-_]?5\\.2[-_.]?pro$", thinking: true, efforts: ["minimal", "low", "medium", "high", "xhigh", "max"], endpoint: "responses" },
      { match: "^gpt[-_]?5\\.2$", thinking: true, efforts: ["minimal", "low", "medium", "high", "xhigh", "max"], endpoint: "responses" },
      { match: "^gpt[-_]?5\\.1$", thinking: true, efforts: ["minimal", "low", "medium", "high", "xhigh", "max"], endpoint: "responses" },
      { match: "^gpt[-_]?5[-_.]?mini$", thinking: true, efforts: ["minimal", "low", "medium", "high", "xhigh", "max"], endpoint: "responses" },
      { match: "^gpt[-_]?5[-_.]?nano$", thinking: true, efforts: ["minimal", "low", "medium", "high", "xhigh", "max"], endpoint: "responses" },
      { match: "^gpt[-_]?5[-_.]?pro$", thinking: true, efforts: ["minimal", "low", "medium", "high", "xhigh", "max"], endpoint: "responses" },
      { match: "^gpt[-_]?5[-_.]?search[-_.]?api$", thinking: true, efforts: ["minimal", "low", "medium", "high", "xhigh", "max"], endpoint: "responses" },
      { match: "^gpt[-_]?5$", thinking: true, efforts: ["minimal", "low", "medium", "high", "xhigh", "max"], endpoint: "responses" },
      { match: "^chat[-_]?latest$", thinking: true, efforts: ["minimal", "low", "medium", "high", "xhigh", "max"], endpoint: "responses" },
      { match: "^o1[-_.]?pro$", thinking: true, efforts: ["low", "medium", "high"] },
      { match: "^o1$", thinking: true, efforts: ["low", "medium", "high"] },
      { match: "^o3[-_.]?pro$", thinking: true, efforts: ["low", "medium", "high"] },
      { match: "^o3[-_.]?mini$", thinking: true, efforts: ["low", "medium", "high"] },
      { match: "^o3$", thinking: true, efforts: ["low", "medium", "high"] },
      { match: "^o4[-_.]?mini$", thinking: true, efforts: ["low", "medium", "high"] },
      { match: "^gpt[-_]?4\\.1[-_.]?nano$", thinking: false, context: 1e6, maxOut: 32768 },
      { match: "^gpt[-_]?4\\.1[-_.]?mini$", thinking: false, context: 1e6, maxOut: 32768 },
      { match: "^gpt[-_]?4\\.1$", thinking: false, context: 1e6, maxOut: 32768 },
      { match: "gpt[-_]?[5-9]", thinking: true, efforts: ["minimal", "low", "medium", "high", "xhigh", "max"], endpoint: "responses" },
      { match: "(^|[^a-z0-9])o[1-9]([^a-z0-9]|$)", thinking: true, efforts: ["low", "medium", "high"] },
      { match: "^gpt[-_]4o[-_]2024[-_]0?5[-_]13", thinking: false, context: 128e3, maxOut: 4096 },
      { match: "^gpt[-_]4o[-_]?mini", thinking: false, context: 128e3, maxOut: 16384 },
      { match: "^gpt[-_]4o", thinking: false, context: 128e3, maxOut: 16384 },
      { match: "^gpt[-_]4[-_]?turbo", thinking: false, context: 128e3, maxOut: 4096 },
      { match: "gpt[-_]4o[-_]2024[-_]0?5[-_]13", thinking: false, context: 128e3, maxOut: 4096 },
      { match: "gpt[-_]4o[-_]?mini", thinking: false, context: 128e3, maxOut: 16384 },
      { match: "gpt[-_]4o", thinking: false, context: 128e3, maxOut: 16384 },
      { match: "gpt[-_]4[-_]?turbo", thinking: false, context: 128e3, maxOut: 4096 },
      { match: "^gpt[-_]?3\\.5[-_]?turbo[-_.]?0?125$", thinking: false, context: 16385 },
      { match: "^gpt[-_]?3\\.5[-_]?turbo[-_.]?1106$", thinking: false, context: 16385 },
      { match: "^gpt[-_]?3\\.5[-_]?turbo[-_.]?instruct$", thinking: false, context: 4096 },
      { match: "^gpt[-_]?3\\.5[-_]?turbo$", thinking: false, context: 16385 }
    ]
  },
  {
    key: "claude",
    label: "Anthropic Claude",
    context: 2e5,
    maxOut: 64e3,
    models: [
      { match: "claude.*opus[-_.](4[-_.][5-9]|[5-9])([-_.]|$)", thinking: true, efforts: ["low", "medium", "high", "xhigh", "max"], context: 1048576, maxOut: 128e3, endpoint: "anthropic" },
      { match: "claude.*opus", thinking: true, efforts: ["low", "medium", "high", "xhigh", "max"], context: 2e5, maxOut: 32e3, endpoint: "anthropic" },
      { match: "claude.*sonnet[-_.]([5-9]|[1-9]\\d)([-_.]|$)", thinking: true, efforts: ["low", "medium", "high", "xhigh", "max"], context: 1048576, maxOut: 128e3, endpoint: "anthropic" },
      { match: "claude.*sonnet", thinking: true, efforts: ["low", "medium", "high", "xhigh", "max"], context: 1048576, maxOut: 64e3, endpoint: "anthropic" },
      { match: "claude.*haiku[-_.]([4-9]|[1-9]\\d)([-_.]|$)", thinking: true, efforts: ["low", "medium", "high"], context: 2e5, maxOut: 64e3, endpoint: "anthropic" },
      { match: "claude[-_.]3[-_.]haiku", thinking: true, efforts: ["low", "medium", "high"], context: 2e5, maxOut: 4096, endpoint: "anthropic" },
      { match: "claude.*haiku", thinking: true, efforts: ["low", "medium", "high"], context: 2e5, maxOut: 8192, endpoint: "anthropic" },
      { match: "claude", thinking: true, efforts: ["low", "medium", "high"], endpoint: "anthropic" }
    ]
  },
  {
    key: "gemini",
    label: "Google Gemini",
    context: 1048576,
    maxOut: 65536,
    models: [
      { match: "gemini[-_.]?2[._]?5[-_.]?flash[-_.]?lite", thinking: true, efforts: ["minimal", "low", "medium", "high"], endpoint: "google" },
      { match: "gemini[-_.]?2[._]?5[-_.]?flash", thinking: true, efforts: ["minimal", "low", "medium", "high"], endpoint: "google" },
      { match: "gemini[-_.]?2[._]?5[-_.]?pro", thinking: true, efforts: ["minimal", "low", "medium", "high"], endpoint: "google" },
      { match: "gemini[-_.]?3[._]?5[-_.]?flash[-_.]?lite", thinking: true, efforts: ["minimal", "low", "medium", "high"], endpoint: "google" },
      { match: "gemini[-_.]?3[._]?1[-_.]?flash[-_.]?lite", thinking: true, efforts: ["minimal", "low", "medium", "high"], endpoint: "google" },
      { match: "gemini[-_.]?3[._]?5[-_.]?flash", thinking: true, efforts: ["minimal", "low", "medium", "high"], endpoint: "google" },
      { match: "gemini[-_.]?3[._]?[6-9][-_.]?flash", thinking: true, efforts: ["minimal", "low", "medium", "high"], endpoint: "google" },
      { match: "gemini[-_.]?3[-_.]?flash", thinking: true, efforts: ["minimal", "low", "medium", "high"], endpoint: "google" },
      { match: "gemini[-_.]?3(\\.[0-9]+)?[-_.]?pro", thinking: true, efforts: ["minimal", "low", "medium", "high"], endpoint: "google" },
      { match: "gemini", thinking: true, efforts: ["minimal", "low", "medium", "high"], endpoint: "google" }
    ]
  },
  {
    key: "grok",
    label: "xAI Grok",
    context: 131072,
    maxOut: 65536,
    models: [
      { match: "grok", thinking: true, efforts: ["low", "medium", "high", "xhigh"] }
    ]
  },
  {
    key: "mistral",
    label: "Mistral\uFF08\u542B Mixtral\uFF09",
    context: 131072,
    maxOut: 32768,
    models: [
      { match: "mistral|mixtral", thinking: true, efforts: ["low", "medium", "high"] }
    ]
  },
  {
    key: "cohere",
    label: "Cohere Command",
    context: 131072,
    maxOut: 65536,
    models: [
      { match: "cohere|command", thinking: true, efforts: ["low", "medium", "high"] }
    ]
  },
  {
    key: "amazon",
    label: "Amazon Nova / Titan",
    context: 2e5,
    maxOut: 65536,
    models: [
      { match: "amazon|nova[-_.]|titan", thinking: true, efforts: ["low", "medium", "high"] }
    ]
  },
  {
    key: "llama",
    label: "Meta Llama",
    context: 131072,
    maxOut: 32768,
    models: [
      { match: "llama", thinking: true, efforts: ["low", "medium", "high"], thinkingParam: "chat_template_kwargs" }
    ]
  },
  {
    key: "gemma",
    label: "Google Gemma\uFF08\u5F00\u6E90\uFF09",
    context: 131072,
    maxOut: 65536,
    models: [
      { match: "gemma", thinking: true, efforts: ["low", "medium", "high"], thinkingParam: "chat_template_kwargs" }
    ]
  },
  {
    key: "gpt-oss",
    label: "OpenAI gpt-oss\uFF08\u5F00\u6E90\uFF09",
    context: 131072,
    maxOut: 65536,
    models: [
      { match: "gpt[-_]?oss", thinking: true, efforts: ["low", "medium", "high"], thinkingParam: "chat_template_kwargs" }
    ]
  },
  {
    key: "nemotron",
    label: "NVIDIA Nemotron",
    context: 131072,
    maxOut: 65536,
    models: [
      { match: "nemotron", thinking: true, efforts: ["low", "medium", "high"], thinkingParam: "chat_template_kwargs" }
    ]
  },
  {
    key: "granite",
    label: "IBM Granite",
    context: 131072,
    maxOut: 65536,
    models: [
      { match: "granite", thinking: true, efforts: ["low", "medium", "high"] }
    ]
  },
  {
    key: "phi",
    label: "Microsoft Phi",
    context: 131072,
    maxOut: 65536,
    models: [
      { match: "phi[-_]?[0-9]", thinking: true, efforts: ["low", "medium", "high"] }
    ]
  },
  {
    key: "deepseek",
    label: "DeepSeek\uFF08V4.1 Flash / V4 Pro\uFF09",
    context: 1048576,
    maxOut: 393216,
    models: [
      { match: "^deepseek[-_.]?v4[-_.]?pro", thinking: true, efforts: ["low", "high", "max"] },
      { match: "^deepseek[-_.]?flash", thinking: true, efforts: ["low", "high", "max"] },
      { match: "^deepseek[-_.]?v4[-_.]?1[-_.]?flash", thinking: true, efforts: ["low", "high", "max"] },
      { match: "^deepseek[-_.]?chat", thinking: true, efforts: ["low", "high", "max"] },
      { match: "^deepseek[-_.]?reasoner", thinking: true, efforts: ["low", "high", "max"] },
      { match: "deepseek.*pro", thinking: true, efforts: ["low", "high", "max"] },
      { match: "deepseek[-_.]?v?4[-_.]?1|deepseek[-_.]?flash|deepseek[-_.]?chat|deepseek[-_.]?reasoner|deepseek[-_.]?v?[23]|deepseek[-_.]?r1", thinking: true, efforts: ["low", "high", "max"] },
      { match: "deepseek", thinking: true, efforts: ["low", "high", "max"] }
    ]
  },
  {
    key: "qwen",
    label: "\u901A\u4E49\u5343\u95EE Qwen",
    context: 131072,
    maxOut: 32768,
    models: [
      { match: "^qwen3\\.8-max", thinking: true, efforts: ["low", "medium", "xhigh"], thinkingParam: "enable_thinking" },
      { match: "^qwen3\\.8-flash", thinking: true, efforts: ["low", "medium", "xhigh"], thinkingParam: "enable_thinking" },
      { match: "^qwen3\\.8-27b", thinking: true, efforts: ["low", "medium", "xhigh"], thinkingParam: "enable_thinking" },
      { match: "^qwen3\\.7-plus", thinking: true, efforts: ["low", "medium", "xhigh"], thinkingParam: "enable_thinking" },
      { match: "qwen", thinking: true, efforts: ["low", "medium", "xhigh"], thinkingParam: "enable_thinking" }
    ]
  },
  {
    key: "glm",
    label: "\u667A\u8C31 GLM",
    context: 128e3,
    maxOut: 16384,
    models: [
      { match: "glm[-_.]4[-_.]?flash([-_.]|$)", thinking: true, efforts: ["low", "medium", "high"], context: 2e5, maxOut: 128e3 },
      { match: "glm[-_.]4[-_.]6v[-_.]?flash([-_.]|$)", thinking: true, efforts: ["low", "medium", "high"] },
      { match: "glm[-_.]4[-_.]7[-_.]?flash([-_.]|$)", thinking: true, efforts: ["low", "medium", "high"], context: 2e5, maxOut: 128e3 },
      { match: "glm[-_.]4[-_.]5[-_.]?flash([-_.]|$)", thinking: true, efforts: ["low", "medium", "high"], context: 131072, maxOut: 98304 },
      { match: "glm[-_.]4[-_.]6v[-_.]?flashx", thinking: true, efforts: ["low", "medium", "high"] },
      { match: "glm[-_.]4[-_.]6v", thinking: true, efforts: ["low", "medium", "high"] },
      { match: "glm[-_.]4[-_.]5v", thinking: true, efforts: ["low", "medium", "high"] },
      { match: "glm[-_.]5v[-_.]?turbo", thinking: true, efforts: ["low", "medium", "high"] },
      { match: "glm[-_.]4[-_.]7[-_.]?flashx", thinking: true, efforts: ["low", "medium", "high"], context: 2e5, maxOut: 128e3 },
      { match: "glm[-_.]4[-_.]7", thinking: true, efforts: ["low", "medium", "high"] },
      { match: "glm[-_.]4[-_.]5[-_.]?air", thinking: true, efforts: ["low", "medium", "high"] },
      { match: "glm[-_.]5[-_.]3[-_.]?flash", thinking: true, efforts: ["low", "medium", "high"], context: 1048576, maxOut: 128e3 },
      { match: "glm[-_.]5[-_.]3", thinking: true, efforts: ["low", "medium", "high"], context: 1048576, maxOut: 128e3 },
      { match: "glm[-_.]5[-_.]2", thinking: true, efforts: ["low", "medium", "high"], context: 1048576, maxOut: 128e3 },
      { match: "glm[-_.]5[-_.]1", thinking: true, efforts: ["low", "medium", "high"], context: 2e5, maxOut: 128e3 },
      { match: "glm[-_.]5[-_.]?turbo", thinking: true, efforts: ["low", "medium", "high"] },
      { match: "glm[-_.]5", thinking: true, efforts: ["low", "medium", "high"] },
      { match: "glm[-_.]4", thinking: true, efforts: ["low", "medium", "high"] },
      { match: "glm", thinking: true, efforts: ["low", "medium", "high"] }
    ]
  },
  {
    key: "kimi",
    label: "Moonshot Kimi",
    context: 262144,
    maxOut: 65536,
    models: [
      { match: "^kimi[-_.]?k3", thinking: true, efforts: ["low", "high", "max"] },
      { match: "^kimi[-_.]?k2\\.7[-_.]?code", thinking: true, efforts: ["low", "high", "max"] },
      { match: "^kimi[-_.]?k2\\.6", thinking: true, efforts: ["low", "high", "max"] },
      { match: "^kimi[-_.]?k2\\.5", thinking: true, efforts: ["low", "high", "max"] },
      { match: "^moonshot[-_.]?v1", thinking: true, efforts: ["low", "high", "max"] },
      { match: "kimi", thinking: true, efforts: ["low", "high", "max"] }
    ]
  },
  {
    key: "minimax",
    label: "MiniMax\uFF08M \u7CFB / abab\uFF09",
    context: 1e6,
    maxOut: 65536,
    models: [
      { match: "^minimax[-_.]?m3", thinking: true, efforts: ["low", "medium", "high"] },
      { match: "^minimax[-_.]?m2\\.7[-_.]?highspeed", thinking: true, efforts: ["low", "medium", "high"] },
      { match: "^minimax[-_.]?m2\\.7", thinking: true, efforts: ["low", "medium", "high"] },
      { match: "^minimax[-_.]?m2\\.5[-_.]?highspeed", thinking: true, efforts: ["low", "medium", "high"] },
      { match: "^minimax[-_.]?m2\\.5", thinking: true, efforts: ["low", "medium", "high"] },
      { match: "^minimax[-_.]?m2(\\.1)?", thinking: true, efforts: ["low", "medium", "high"] },
      { match: "minimax|abab", thinking: true, efforts: ["low", "medium", "high"] }
    ]
  },
  {
    key: "doubao",
    label: "\u5B57\u8282\u8C46\u5305 Doubao",
    context: 262144,
    maxOut: 65536,
    models: [
      { match: "^doubao[-_.]?seed[-_.]?2\\.1[-_.]?pro", thinking: true, efforts: ["low", "medium", "high"], thinkingParam: "thinking" },
      { match: "^doubao[-_.]?seed[-_.]?2\\.1[-_.]?turbo", thinking: true, efforts: ["low", "medium", "high"], thinkingParam: "thinking" },
      { match: "^doubao[-_.]?seed[-_.]?evolving", thinking: true, efforts: ["low", "medium", "high"], thinkingParam: "thinking" },
      { match: "doubao", thinking: true, efforts: ["low", "medium", "high"], thinkingParam: "thinking" }
    ]
  },
  {
    key: "hunyuan",
    label: "\u817E\u8BAF\u6DF7\u5143 Hunyuan",
    context: 131072,
    maxOut: 65536,
    models: [
      { match: "^hunyuan[-_.]?turbos", thinking: true, efforts: ["low", "medium", "high"], thinkingParam: "chat_template_kwargs" },
      { match: "^hunyuan[-_.]?t1", thinking: true, efforts: ["low", "medium", "high"], thinkingParam: "chat_template_kwargs" },
      { match: "^hunyuan[-_.]?a13b", thinking: true, efforts: ["low", "medium", "high"], thinkingParam: "chat_template_kwargs" },
      { match: "^hunyuan[-_.]?pro", thinking: true, efforts: ["low", "medium", "high"], thinkingParam: "chat_template_kwargs" },
      { match: "hunyuan", thinking: true, efforts: ["low", "medium", "high"], thinkingParam: "chat_template_kwargs" }
    ]
  },
  {
    key: "ernie",
    label: "\u767E\u5EA6\u6587\u5FC3 Ernie",
    context: 131072,
    maxOut: 65536,
    models: [
      { match: "^ernie[-_.]?5\\.1", thinking: true, efforts: ["low", "medium", "high"] },
      { match: "^ernie[-_.]?5\\.0", thinking: true, efforts: ["low", "medium", "high"] },
      { match: "^ernie[-_.]?x1", thinking: true, efforts: ["low", "medium", "high"] },
      { match: "^ernie[-_.]?4\\.5[-_.]?turbo[-_.]?vl", thinking: true, efforts: ["low", "medium", "high"] },
      { match: "^ernie[-_.]?4\\.5[-_.]?turbo", thinking: true, efforts: ["low", "medium", "high"] },
      { match: "^ernie[-_.]?4\\.5[-_.]?8k", thinking: true, efforts: ["low", "medium", "high"] },
      { match: "ernie", thinking: true, efforts: ["low", "medium", "high"] }
    ]
  },
  {
    key: "baichuan",
    label: "\u767E\u5DDD Baichuan",
    context: 131072,
    maxOut: 65536,
    models: [
      { match: "baichuan", thinking: true, efforts: ["low", "medium", "high"] }
    ]
  },
  {
    key: "sensechat",
    label: "\u5546\u6C64 SenseChat / SenseNova",
    context: 131072,
    maxOut: 65536,
    models: [
      { match: "sensechat|sensenova", thinking: true, efforts: ["low", "medium", "high"] }
    ]
  },
  {
    key: "yi",
    label: "\u96F6\u4E00\u4E07\u7269 Yi",
    context: 131072,
    maxOut: 65536,
    models: [
      { match: "yi[-_.]", thinking: true, efforts: ["low", "medium", "high"] }
    ]
  },
  {
    key: "minicpm",
    label: "\u9762\u58C1 MiniCPM",
    context: 131072,
    maxOut: 65536,
    models: [
      { match: "minicpm", thinking: true, efforts: ["low", "medium", "high"] }
    ]
  },
  {
    key: "skywork",
    label: "\u6606\u4ED1\u4E07\u7EF4 Skywork",
    context: 131072,
    maxOut: 65536,
    models: [
      { match: "skywork", thinking: true, efforts: ["low", "medium", "high"] }
    ]
  },
  {
    key: "step",
    label: "\u9636\u8DC3\u661F\u8FB0 Step",
    context: 131072,
    maxOut: 65536,
    models: [
      { match: "step[-_]", thinking: true, efforts: ["low", "medium", "high"] }
    ]
  },
  {
    key: "muse",
    label: "Muse Spark",
    context: 131072,
    maxOut: 65536,
    models: [
      { match: "muse", thinking: true, efforts: ["low", "medium", "high"] }
    ]
  },
  {
    key: "spark",
    label: "\u8BAF\u98DE\u661F\u706B Spark",
    context: 131072,
    maxOut: 65536,
    models: [
      { match: "spark[-_.]", thinking: true, efforts: ["low", "medium", "high"] }
    ]
  },
  {
    key: "agnes",
    label: "Agnes\uFF08\u81EA\u7814 SILAM\uFF09",
    context: 512e3,
    maxOut: 65536,
    models: [
      { match: "agnes.*pro.*beta", thinking: true, efforts: ["low", "medium", "high"], thinkingParam: "chat_template_kwargs" },
      { match: "agnes.*pro", thinking: true, efforts: ["low", "medium", "high"], thinkingParam: "chat_template_kwargs" },
      { match: "agnes", thinking: true, efforts: ["low", "medium", "high"], thinkingParam: "chat_template_kwargs" }
    ]
  },
  {
    key: "note",
    label: "\u70B9\u70B9\u7B14\u8BB0 / \u5C0F\u7EA2\u4E66\uFF08dots\uFF09",
    context: 512e3,
    maxOut: 65536,
    models: [
      { match: "(^|[^a-z])dot[-_.]?s?(\\d|[^a-z]|$)", thinking: true, efforts: ["low", "medium", "high"] }
    ]
  },
  {
    key: "mimo",
    label: "\u5C0F\u7C73 MiMo",
    context: 131072,
    maxOut: 65536,
    models: [
      { match: "mimo", thinking: true, efforts: ["low", "medium", "high"] }
    ]
  },
  {
    key: "ling",
    label: "Ling",
    context: 131072,
    maxOut: 65536,
    models: [
      { match: "ling[-_]?\\d", thinking: true, efforts: ["low", "medium", "high"] }
    ]
  }
];
var NIM_MODELS = [
  { id: "deepseek-v4.1-flash", publisher: "DeepSeek AI", context: 1048576, inputModalities: ["text", "image"], maxOutput: 262144, functionCalling: true, structuredOutput: true, reasoning: true },
  { id: "diffusiongemma-26b-a4b-it", publisher: "Google", context: 262144, inputModalities: ["text", "image", "video"], functionCalling: true, structuredOutput: false, reasoning: true },
  { id: "gemma-4-31b-it", publisher: "Google", context: 262144, inputModalities: ["text", "image", "video"], maxOutput: 1024, functionCalling: true, structuredOutput: false, reasoning: true },
  { id: "glm-5-3", publisher: "Z.ai", context: 1048576, inputModalities: ["text"], functionCalling: true, structuredOutput: true, reasoning: true },
  { id: "glm-5-3-flash", publisher: "Z.ai", context: 1048576, inputModalities: ["text", "image"], functionCalling: true, structuredOutput: true, reasoning: true },
  { id: "gpt-oss-20b", publisher: "OpenAI", context: 131072, inputModalities: ["text"], maxOutput: 4096, functionCalling: true, structuredOutput: true, reasoning: true },
  { id: "ising-calibration-1-35b-a3b", publisher: "NVIDIA", context: 262144, inputModalities: ["image", "text"], functionCalling: false, structuredOutput: false, reasoning: true },
  { id: "ising-calibration-1.5-31b", publisher: "NVIDIA", context: 262144, inputModalities: ["image", "text"], functionCalling: false, structuredOutput: false, reasoning: false },
  { id: "kimi-k3", publisher: "Moonshot AI", context: 1048576, inputModalities: ["text", "image"], maxOutput: 16384, functionCalling: true, structuredOutput: true, reasoning: true },
  { id: "laguna-xs-2.1", publisher: "Poolside", context: 262144, inputModalities: ["text"], functionCalling: true, structuredOutput: false, reasoning: true },
  { id: "llama-3.1-nemoguard-8b-content-safety", publisher: "NVIDIA", context: 131072, inputModalities: ["text"], functionCalling: false, structuredOutput: false, reasoning: false },
  { id: "llama-3.1-nemoguard-8b-topic-control", publisher: "NVIDIA", context: 131072, inputModalities: ["text"], functionCalling: false, structuredOutput: false, reasoning: false },
  { id: "llama-3.1-nemotron-safety-guard-8b-v3", publisher: "NVIDIA", context: 8192, inputModalities: ["text"], functionCalling: false, structuredOutput: false, reasoning: true },
  { id: "llama-3.2-11b-vision-instruct", publisher: "Meta", context: 131072, inputModalities: ["text", "image"], functionCalling: false, structuredOutput: false, reasoning: false },
  { id: "llama-3.2-90b-vision-instruct", publisher: "Meta", context: 131072, inputModalities: ["text", "image"], functionCalling: false, structuredOutput: false, reasoning: false },
  { id: "llama-guard-4-12b", publisher: "Meta", context: 163840, inputModalities: ["text", "image"], functionCalling: false, structuredOutput: false, reasoning: false },
  { id: "muse-glimmer-30b", publisher: "Meta", context: 131072, inputModalities: ["text", "image"], functionCalling: true, structuredOutput: false, reasoning: true },
  { id: "nemotron-3-nano-omni-30b-a3b-reasoning", publisher: "NVIDIA", context: 262144, inputModalities: ["video", "audio", "image", "text"], functionCalling: true, structuredOutput: false, reasoning: true },
  { id: "nemotron-3-super-120b-a12b", publisher: "NVIDIA", context: 1048576, inputModalities: ["text"], functionCalling: true, structuredOutput: true, reasoning: true },
  { id: "nemotron-3-ultra-550b-a55b", publisher: "NVIDIA", context: 1048576, inputModalities: ["text"], maxOutput: 16384, functionCalling: true, structuredOutput: false, reasoning: true },
  { id: "nemotron-3.5-content-safety", publisher: "NVIDIA", context: 131072, inputModalities: ["text", "image"], functionCalling: true, structuredOutput: false, reasoning: true },
  { id: "nemotron-3.5-lightning-30b-a3b", publisher: "NVIDIA", context: 1048576, inputModalities: ["text"], functionCalling: true, structuredOutput: true, reasoning: true },
  { id: "paligemma", publisher: "Google", context: 8192, inputModalities: ["text", "image"], functionCalling: false, structuredOutput: false, reasoning: false }
];

// packages/core/dist/modelCapabilities.js
function isNimEndpoint(options = {}) {
  const provider = String(options.provider ?? "").toLowerCase();
  const baseUrl = String(options.baseUrl ?? "").toLowerCase();
  return /(^|[-_/])nim($|[-_/])/.test(provider) || /nvidia/.test(provider) || /integrate\.api\.nvidia\.com|build\.nvidia\.com|nvidia\.com\/nim/.test(baseUrl);
}
function normalizeModelId(modelId) {
  const raw = String(modelId ?? "").trim().toLowerCase();
  if (!raw)
    return "";
  const tail = raw.includes("/") ? raw.slice(raw.lastIndexOf("/") + 1) : raw;
  return tail.replace(/:latest$/, "");
}
function isNonChatModel(modelId) {
  return NON_CHAT_MODEL_RE.test(normalizeModelId(modelId));
}
var nimById = new Map(NIM_MODELS.map((m) => [m.id.toLowerCase(), m]));
function findNimModelCapability(modelId) {
  const id = normalizeModelId(modelId);
  if (!id)
    return void 0;
  const exact = nimById.get(id);
  if (exact)
    return exact;
  for (const [key, value] of nimById) {
    if (id === key || id.endsWith(`/${key}`) || id.endsWith(`-${key}`))
      return value;
  }
  return void 0;
}
function nimCapabilities(hit2) {
  const modalities = hit2.inputModalities.filter((m) => m === "text" || m === "image" || m === "audio" || m === "video");
  return {
    contextWindow: hit2.context,
    ...hit2.maxOutput !== void 0 ? { maxOutput: hit2.maxOutput } : {},
    inputModalities: modalities,
    vision: modalities.includes("image"),
    ...hit2.reasoning !== void 0 ? { thinking: hit2.reasoning, ...hit2.reasoning ? { thinkingEfforts: ["low", "medium", "high"] } : {} } : {},
    ...hit2.functionCalling !== void 0 ? { functionCalling: hit2.functionCalling } : {},
    ...hit2.structuredOutput !== void 0 ? { structuredOutput: hit2.structuredOutput } : {}
  };
}
var vendorRegexCache = /* @__PURE__ */ new WeakMap();
function vendorRegex(model) {
  if (vendorRegexCache.has(model))
    return vendorRegexCache.get(model) ?? null;
  let compiled = null;
  try {
    compiled = new RegExp(model.match, "i");
  } catch {
    compiled = null;
  }
  vendorRegexCache.set(model, compiled);
  return compiled;
}
function findVendorCapability(modelId) {
  const id = normalizeModelId(modelId);
  if (!id)
    return void 0;
  for (const vendor of VENDOR_CAPABILITIES) {
    for (const model of vendor.models) {
      const re = vendorRegex(model);
      if (re && re.test(id))
        return { vendor, model };
    }
  }
  return void 0;
}
var SUPPLEMENT_VENDORS = [
  {
    key: "subq",
    label: "SubQ\uFF08Savant / Snap\uFF09",
    models: [
      {
        // 官方文档（docs.subq.ai）：Savant 永远先思考再回答，档位只有 low / high / max，
        // 且**不能关闭**（reasoning_effort: "none" 会 400）；上下文 4M。
        match: "^subq[-_]?savant",
        thinking: true,
        efforts: ["low", "high", "max"],
        context: 4e6,
        // 官方建议 max_tokens 超过 16000（思考与正文共用这份预算），
        // 这里给 64k：既够长答案，也不会把上游默认的 4096 顶死。
        maxOut: 64e3
      },
      {
        match: "^subq[-_]?snap",
        thinking: true,
        efforts: ["low", "high", "max"],
        context: 1e6,
        maxOut: 64e3
      }
    ]
  }
];
function findSupplementCapability(id) {
  for (const vendor of SUPPLEMENT_VENDORS) {
    for (const model of vendor.models) {
      const re = new RegExp(model.match, "i");
      if (re.test(id))
        return { vendor, model };
    }
  }
  return void 0;
}
function inferModelCapabilities(modelId, options = {}) {
  const id = String(modelId ?? "").trim();
  if (!id)
    return { source: "none" };
  if (isNimEndpoint(options)) {
    const nim = findNimModelCapability(id);
    if (nim)
      return { ...nimCapabilities(nim), source: "nim-catalog" };
  }
  if (isNonChatModel(id))
    return { source: "none", nonChat: true };
  const hit2 = findSupplementCapability(id) ?? findVendorCapability(id);
  if (!hit2)
    return { source: "none" };
  const { vendor, model } = hit2;
  const capabilities = {
    source: "vendor-table",
    vendor: vendor.key,
    thinking: model.thinking,
    ...model.efforts && model.efforts.length > 0 ? { thinkingEfforts: [...model.efforts] } : {},
    ...(model.context ?? vendor.context) !== void 0 ? { contextWindow: model.context ?? vendor.context } : {},
    ...(model.maxOut ?? vendor.maxOut) !== void 0 ? { maxOutput: model.maxOut ?? vendor.maxOut } : {}
  };
  return capabilities;
}
function parseUpstreamCapabilities(raw) {
  const num = (v) => typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : void 0;
  const limit = raw.limit;
  const opencodeCaps = raw.capabilities;
  const contextWindow = num(raw.context_length) ?? num(raw.context_window) ?? num(raw.max_context_length) ?? num(raw.context_size) ?? num(raw.top_provider?.context_length) ?? num(raw.model_info?.context_length) ?? num(limit?.context);
  const maxOutput = num(raw.max_output) ?? num(raw.max_output_tokens) ?? num(raw.max_completion_tokens) ?? num(raw.max_tokens) ?? num(raw.top_provider?.max_completion_tokens) ?? num(limit?.output);
  const modalitiesRaw = Array.isArray(raw.input_modalities) ? raw.input_modalities : Array.isArray(raw.architecture?.input_modalities) ? raw.architecture.input_modalities : Array.isArray(raw.modalities?.input) ? raw.modalities.input : [];
  const normalizeModality = (m) => {
    if (typeof m !== "string")
      return void 0;
    const value = m.trim().toLowerCase();
    if (value === "text")
      return "text";
    if (value.startsWith("image"))
      return "image";
    if (value.startsWith("audio"))
      return "audio";
    if (value.startsWith("video"))
      return "video";
    return void 0;
  };
  const inputModalities = [...new Set(modalitiesRaw.map(normalizeModality).filter((m) => m !== void 0))].slice(0, 4);
  const reasoning = raw.reasoning;
  const effortsRaw = Array.isArray(raw.thinking_efforts) ? raw.thinking_efforts : Array.isArray(reasoning?.supported_efforts) ? reasoning.supported_efforts : Array.isArray(opencodeCaps?.reasoning?.effort) ? opencodeCaps.reasoning.effort : void 0;
  const thinkingEfforts = effortsRaw?.filter((x) => typeof x === "string").slice(0, 10);
  const vision = raw.vision === true || raw.supports_vision === true || inputModalities.includes("image");
  const thinking = raw.thinking === true || Boolean(reasoning) || (thinkingEfforts?.length ?? 0) > 0;
  const functionCalling = raw.supports_function_calling === true || raw.supports_tool_calling === true || raw.function_calling === true || raw.tool_call === true || opencodeCaps?.tools?.supported === true;
  const structuredOutput = raw.supports_structured_output === true || raw.structured_output === true || raw.response_format === true || opencodeCaps?.structured_output === true;
  return {
    ...contextWindow !== void 0 ? { contextWindow } : {},
    ...maxOutput !== void 0 ? { maxOutput } : {},
    ...inputModalities.length > 0 ? { inputModalities } : {},
    ...vision ? { vision: true } : {},
    ...thinking ? { thinking: true } : {},
    ...thinkingEfforts && thinkingEfforts.length > 0 ? { thinkingEfforts } : {},
    ...functionCalling ? { functionCalling: true } : {},
    ...structuredOutput ? { structuredOutput: true } : {}
  };
}
function enrichModelSpec(raw, options = {}) {
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  if (!id)
    return { id: "" };
  const upstream = parseUpstreamCapabilities(raw);
  const inferred = inferModelCapabilities(id, options);
  const { source: _source, vendor: _vendor, nonChat: _nonChat, ...inferredCaps } = inferred;
  void _source;
  void _vendor;
  void _nonChat;
  const merged = { ...inferredCaps, ...upstream };
  if (merged.vision === void 0 && merged.inputModalities?.includes("image"))
    merged.vision = true;
  if (merged.vision === true && !merged.inputModalities)
    merged.inputModalities = ["text", "image"];
  return { id, ...merged };
}

// packages/services/dist/events.js
var StreamChunkBatcher = class {
  onFlush;
  buffer = [];
  charCount = 0;
  timer = null;
  flushIntervalMs = 20;
  // 20ms：降低流式增量延迟（原 40ms 观感偏慢）
  maxBatchChars = 24e3;
  // §5 规格：24000 字
  constructor(onFlush) {
    this.onFlush = onFlush;
  }
  /** 添加单个数据块 */
  push(chunk) {
    this.buffer.push(chunk);
    this.charCount += chunk.content.length;
    if (this.charCount >= this.maxBatchChars) {
      this.flushNow();
    } else {
      if (!this.timer) {
        this.timer = setTimeout(() => {
          this.timer = null;
          this.flushNow();
        }, this.flushIntervalMs);
      }
    }
  }
  /** 手动立即合批 */
  flushNow() {
    if (this.buffer.length === 0)
      return;
    const chunks = this.buffer.splice(0, this.buffer.length);
    const totalChars = chunks.reduce((s, c) => s + c.content.length, 0);
    this.charCount = 0;
    this.onFlush({
      chunks,
      totalChars,
      emittedAt: Date.now()
    });
  }
  /** 停止定时器并清空缓冲 */
  close() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.flushNow();
  }
};

// packages/services/dist/soulReview.js
function reportQuestOutcome(input) {
  if (!input.onOutcome)
    return;
  if (input.terms.length === 0)
    return;
  if (input.outcome === "aborted")
    return;
  try {
    input.onOutcome({
      terms: [...input.terms],
      outcome: input.ok === true ? "answered" : input.ok === null ? "not-found" : "rejected"
    });
  } catch (err) {
    input.onError?.(err instanceof Error ? err.message : String(err));
  }
}
function createSoulReview(input) {
  const decision = input.decision;
  const isDelegate = Boolean(decision?.acceptance && decision.mode === "delegate");
  const isQuest = decision?.mode === "quest";
  if (!isDelegate && !isQuest && !input.hasPlatform)
    return null;
  const checkAcceptance = (text) => {
    if (!isDelegate || !decision?.acceptance)
      return null;
    try {
      const outcome = verify({ acceptance: decision.acceptance, result: text, stages: decision.stages });
      if (outcome.ok !== false)
        return null;
      const failed2 = outcome.checks.filter((c) => !c.ok).map((c) => `${c.check}\uFF08${c.evidence}\uFF09`);
      return { ok: false, note: `\u4EA4\u4ED8\u672A\u8FBE\u5230\u9A8C\u6536\u6807\u51C6\uFF1A${failed2.slice(0, 3).join("\uFF1B")}` };
    } catch (err) {
      input.onError?.(`\u9A8C\u6536\u6838\u5BF9\u5F02\u5E38\uFF08\u672C\u8F6E\u5DF2\u8DF3\u8FC7\uFF09\uFF1A${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  };
  const checkSources = (text) => {
    if (!isQuest)
      return null;
    try {
      const outcome = verifySources({ text, mode: decision?.mode, stages: decision?.stages });
      if (outcome.ok !== false)
        return null;
      const failed2 = outcome.checks.filter((c) => !c.ok).map((c) => `${c.check}\uFF08${c.evidence}\uFF09`);
      return { ok: false, note: `\u6C42\u7D22\u7ED3\u8BBA\u7684\u6765\u6E90\u4E0D\u591F\u683C\uFF1A${failed2.slice(0, 3).join("\uFF1B")}` };
    } catch (err) {
      input.onError?.(`\u6765\u6E90\u6838\u9A8C\u5F02\u5E38\uFF08\u672C\u8F6E\u5DF2\u8DF3\u8FC7\uFF09\uFF1A${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  };
  return {
    needed: true,
    check(info) {
      const acceptance = checkAcceptance(info.finalText);
      if (acceptance)
        return acceptance;
      const sources = checkSources(info.finalText);
      if (sources)
        return sources;
      return null;
    },
    snapshot(finalText) {
      if (isQuest) {
        try {
          const sources = verifySources({ text: finalText, mode: decision?.mode, stages: decision?.stages });
          if (sources.ok === false)
            return sources;
        } catch {
        }
      }
      if (isDelegate && decision?.acceptance) {
        try {
          return verify({ acceptance: decision.acceptance, result: finalText, stages: decision.stages });
        } catch {
          return null;
        }
      }
      return null;
    }
  };
}

// packages/services/dist/turnAssembly.js
function assembleTurn(input) {
  const history = [...input.history];
  let compactedHistory = history;
  let compacted = false;
  if (input.contextWindow > 0 && history.length > 0) {
    const plan = planCompaction(history, {
      contextWindowTokens: input.contextWindow,
      ...input.compressRatio !== void 0 ? { reserveTokens: Math.max(0, Math.round(input.contextWindow * (1 - input.compressRatio))) } : {},
      ...input.targetRatio !== void 0 && input.compressRatio !== void 0 ? { keepRecentTokens: Math.max(0, Math.round(input.contextWindow * (input.compressRatio - input.targetRatio))) } : {},
      minKeepRecent: 4
    });
    if (plan.needed) {
      const applied = applyCompaction(history, plan, { summaryItemChars: 240, toolResultChars: 2e3 });
      compactedHistory = applied.messages;
      compacted = true;
      input.onCompact?.({
        summary: applied.summary,
        dropped: applied.dropped,
        beforeTokens: plan.usedTokens,
        afterTokens: plan.keptTokens,
        unstoppable: plan.cut === 0
      });
    }
  }
  const parts = input.attachment?.parts ?? [];
  return {
    compacted,
    messages: [
      { role: "system", content: input.stableContent },
      ...compactedHistory,
      {
        role: "user",
        content: parts.length > 0 ? [{ type: "text", text: input.userText }, ...parts] : input.userText
      }
    ]
  };
}

// packages/services/dist/outputPipeline.js
function createOutputPipeline(options) {
  const enabled = options.filterOutput !== false;
  const textFilter = createStreamFilter({ streaming: true });
  const reasoningFilter = createStreamFilter({ streaming: true });
  let last = null;
  const mirror = (kind, text) => {
    const session = options.kernelSession;
    if (!session || !text)
      return;
    try {
      if (kind === "chunk")
        session.delta(text);
      else
        session.reasoning(text);
    } catch {
    }
  };
  const emitTail = (kind, text) => {
    if (!text)
      return;
    options.onChunk({ content: text, meta: { type: kind } });
    mirror(kind, text);
  };
  return {
    push(kind, text) {
      if (!enabled) {
        emitTail(kind, text);
        last = kind;
        return;
      }
      const filtered = (kind === "chunk" ? textFilter : reasoningFilter).push(text);
      if (!filtered)
        return;
      last = kind;
      options.onChunk({ content: filtered, meta: { type: kind } });
      mirror(kind, filtered);
    },
    flushBoundary() {
      if (!enabled)
        return;
      const order = last === "chunk" ? ["chunk", "reasoning"] : ["reasoning", "chunk"];
      for (const kind of order) {
        emitTail(kind, (kind === "chunk" ? textFilter : reasoningFilter).flush());
      }
      last = null;
    },
    flushAll() {
      if (!enabled)
        return;
      const order = last === "chunk" ? ["chunk", "reasoning"] : ["reasoning", "chunk"];
      for (const kind of order) {
        emitTail(kind, (kind === "chunk" ? textFilter : reasoningFilter).flush());
      }
      last = null;
    }
  };
}

// packages/services/dist/chat.js
var PermRequestBus = class {
  /** 委托内核 ApprovalBroker（多端一次结算 + 幂等 + pass 语义）；投票端由构造参数给出。 */
  broker;
  constructor(timeoutMs = 3e5, onSettled, voters = ["ui"]) {
    this.broker = new ApprovalBroker({
      timeoutMs,
      voters: voters.length > 0 ? voters : ["ui"],
      ...onSettled ? { onSettled: (outcome) => onSettled(outcome.eventId) } : {}
    });
  }
  request(decision) {
    return this.broker.request({
      eventId: decision.requestId,
      toolName: decision.toolName,
      ...decision.target ? { target: decision.target } : {},
      ...decision.reason ? { reason: decision.reason } : {}
    }).then((outcome) => ({
      choice: outcome.choice,
      ...outcome.customReason ? { customReason: outcome.customReason } : {}
    }));
  }
  /** 结算某请求（由 shell 的 perm:respond 调用）。已结算/未知一律 false（幂等）。 */
  resolve(requestId, choice, customReason, voter = "ui") {
    return this.broker.respond(requestId, voter, choice, customReason);
  }
  /** 清理全部挂起请求（会话终止/应用退出）。 */
  clearAll() {
    this.broker.clearAll();
  }
  /** 当前挂起快照（重连的端据此恢复弹窗，不必等用户重新触发）。 */
  pending() {
    return this.broker.list();
  }
  get size() {
    return this.broker.size;
  }
};
function kindOfTool(permissions) {
  if (!permissions)
    return "read";
  if (permissions.terminal)
    return "terminal";
  if (permissions.browser)
    return "network";
  if (permissions.network)
    return "network";
  if (permissions.write)
    return "write";
  return "read";
}
function isConcurrencySafeTool(registry, name) {
  const permissions = registry?.get(name)?.permissions;
  if (!permissions)
    return false;
  if (permissions.read !== true)
    return false;
  return !permissions.write && !permissions.terminal && !permissions.network && !permissions.browser;
}
var InternalToolExecutor = class {
  opts;
  constructor(opts) {
    this.opts = opts;
  }
  async invoke(toolCall) {
    const { registry, sandbox, permBus } = this.opts;
    const tool = registry?.get(toolCall.name);
    const args = toolCall.args ?? {};
    const sessionRoot = this.opts.resolveWorkspaceRoot?.(this.opts.sessionId);
    const sandboxDecision = sandbox ? sandbox.checkPermission({
      agentId: this.opts.agentId,
      sessionId: this.opts.sessionId,
      toolName: toolCall.name,
      target: toolTargetOf(categoryForToolPermissions(tool?.permissions), args),
      kind: kindOfTool(tool?.permissions)
    }, sessionRoot ? { workspaceRoot: sessionRoot } : void 0) : void 0;
    const ruleDecision = this.opts.guardToolCall?.({
      toolName: toolCall.name,
      args,
      sessionId: this.opts.sessionId,
      kind: kindOfTool(tool?.permissions),
      target: toolTargetOf(categoryForToolPermissions(tool?.permissions), args),
      workspaceRoot: sessionRoot
    });
    const decision = decideToolCall({
      toolName: toolCall.name,
      args,
      agent: { toolAllowlist: this.opts.toolAllowlist },
      known: Boolean(tool),
      assembled: Boolean(registry && sandbox),
      ...tool ? { toolPermissions: tool.permissions } : {},
      ...this.opts.permissionPolicy ? { permissions: this.opts.permissionPolicy() } : {},
      ...sandboxDecision ? { sandbox: { action: sandboxDecision.action, reason: sandboxDecision.reason, level: sandboxDecision.level } } : {},
      rule: ruleDecision ?? null,
      ...this.opts.sensitiveAlwaysConfirm ? { sensitiveAlwaysConfirm: this.opts.sensitiveAlwaysConfirm() } : {},
      ...this.opts.autoConfirm ? { autoConfirm: true } : {}
    });
    if (decision.action === "deny") {
      return { ok: false, content: `[\u9519\u8BEF] ${decision.reason}`, error: decision.code };
    }
    if (decision.action === "confirm") {
      const requestId = `perm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const reason = decision.code === "sensitive-confirm" ? decision.sensitive?.reason : void 0;
      this.opts.onPermissionRequest?.({
        requestId,
        sessionId: this.opts.sessionId,
        toolName: toolCall.name,
        ...decision.target ? { target: decision.target } : {},
        kind: kindOfTool(tool?.permissions),
        ...decision.sensitive?.category ? { category: decision.sensitive.category } : {},
        ...reason ? { reason } : {}
      });
      const result2 = await permBus.request({ requestId, toolName: toolCall.name, target: decision.target, reason });
      if (result2.choice === "deny") {
        return {
          ok: false,
          content: `[\u9519\u8BEF] \u786E\u8BA4\u88AB\u62D2\u7EDD\uFF1A${result2.customReason ?? "\u7528\u6237\u62D2\u7EDD"}${reason ? `\uFF08${reason}\uFF09` : ""}`,
          error: "denied"
        };
      }
      if (result2.choice === "allow-session" && decision.rememberable) {
        sandbox?.approveToolForSession(this.opts.agentId, toolCall.name, this.opts.sessionId);
      }
    }
    const hookInput = {
      toolName: toolCall.name,
      args: toolCall.args ?? {},
      sessionId: this.opts.sessionId
    };
    if (this.opts.beforeTool) {
      try {
        const verdict2 = await this.opts.beforeTool(hookInput);
        if (verdict2 && verdict2.allow === false) {
          return {
            ok: false,
            content: `[\u9519\u8BEF] \u6269\u5C55\u5426\u51B3\u4E86\u5DE5\u5177\u8C03\u7528\uFF1A${verdict2.reason ?? "\u672A\u8BF4\u660E\u539F\u56E0"}`,
            error: "extension-veto"
          };
        }
      } catch {
      }
    }
    if (!tool) {
      return { ok: false, content: `[\u9519\u8BEF] \u672A\u77E5\u5DE5\u5177 ${toolCall.name}\uFF08\u4E0D\u5728\u6CE8\u518C\u8868\uFF09`, error: "unknown-tool" };
    }
    const result = await tool.execute({
      agentId: this.opts.agentId,
      sessionId: this.opts.sessionId,
      platform: this.opts.platform,
      params: toolCall.args
    });
    try {
      this.opts.afterTool?.({
        ...hookInput,
        ok: result.ok,
        ...result.error ? { error: result.error } : {}
      });
    } catch {
    }
    return { ok: result.ok, content: result.content, error: result.error };
  }
};
function imageAttachmentParts(text, read) {
  const parts = [];
  const skipped = [];
  if (!read)
    return { parts, skipped };
  const closed = /【附件】([^\n]*?)【\/附件】/g;
  const legacy = /【附件】([^\n]+)/g;
  const found = /* @__PURE__ */ new Set();
  const collect = (regex, trimClosingMarker) => {
    let match;
    while ((match = regex.exec(text)) !== null) {
      let path22 = match[1]?.trim() ?? "";
      if (!path22)
        continue;
      if (trimClosingMarker) {
        const index = path22.indexOf("\u3010/\u9644\u4EF6\u3011");
        if (index >= 0)
          path22 = path22.slice(0, index).trim();
      }
      if (!path22 || found.has(path22))
        continue;
      found.add(path22);
      const image = read(path22);
      if (!image)
        continue;
      if ("error" in image)
        skipped.push({ path: path22, reason: image.error });
      else
        parts.push({ type: "image", mime: image.mime, base64: image.base64 });
    }
  };
  collect(closed, false);
  collect(legacy, true);
  return { parts, skipped };
}
var ChatService = class _ChatService {
  opts;
  permBus;
  /** sessionId → 当前运行中的转向总线（steer 注入用） */
  steerBuses = /* @__PURE__ */ new Map();
  aborts = /* @__PURE__ */ new Map();
  /** 每会话上一轮广播的工具名（用于算差异；只存名字，不存 schema）。 */
  toolSurfaces = /* @__PURE__ */ new Map();
  /** sessionId → 暂停门（当前流结束即清理；暂停不打断正在执行的工具）。 */
  pauseGates = /* @__PURE__ */ new Map();
  /** sessionId → 上一轮 stable 段 + 输入指纹；同输入下必须字节级不变。 */
  stableSegments = /* @__PURE__ */ new Map();
  constructor(opts = {}) {
    this.opts = opts;
    this.permBus = new PermRequestBus(opts.permTimeoutMs ?? 3e5, (requestId) => this.opts.onPermissionResolved?.(requestId), opts.permVoters);
  }
  /** 供 shell 的 perm:respond 与移动端 WS 调用（voter 缺省 "ui"）。 */
  resolvePermission(requestId, choice, customReason, voter = "ui") {
    return this.permBus.resolve(requestId, choice, customReason, voter);
  }
  /** 停止某会话的进行中流（abort 后工具轮以 aborted 收束）。 */
  stop(sessionId) {
    const controller = this.aborts.get(sessionId);
    if (!controller)
      return false;
    controller.abort();
    this.aborts.delete(sessionId);
    this.steerBuses.delete(sessionId);
    this.pauseGates.delete(sessionId);
    return true;
  }
  /**
   * 暂停某会话：只置门状态，当前工具执行完才在下一个边界等待。
   * 返回 false = 该会话当前没有运行中的流（UI 不必显示暂停态）。
   */
  pause(sessionId) {
    const gate = this.pauseGates.get(sessionId);
    if (!gate)
      return false;
    gate.pause();
    return true;
  }
  /** 恢复某会话；返回 false = 该会话没有可恢复的运行流。 */
  resume(sessionId) {
    const gate = this.pauseGates.get(sessionId);
    if (!gate)
      return false;
    gate.resume();
    return true;
  }
  /** 查询暂停态（供壳层 push 事件/幂等 UI 使用）。 */
  isPaused(sessionId) {
    return this.pauseGates.get(sessionId)?.isPaused() ?? false;
  }
  /**
   * 子代理作用域运行（P1-5 第一步）：复用同一套 LLM/平台/规则/沙箱，但：
   *   · 工具面强制收窄到调用方给的 allowlist（只读工具）；
   *   · 历史隔离（不继承父会话，避免子代理被父上下文带偏）；
   *   · 独立 ChatService 实例，不污染父会话的 steer/abort 映射。
   * 只供壳层内部使用，不暴露 IPC。
   */
  async runScoped(input, allowlist, signal, history = []) {
    const scoped = new _ChatService({
      ...this.opts,
      toolAllowlist: allowlist,
      getToolAllowlist: () => allowlist,
      getHistory: () => history
    });
    return scoped.stream({ ...input, signal });
  }
  /** 主入口：流式对话。 */
  async stream(input, sink) {
    const { platform, registry, sandbox, agent } = this.opts;
    const sessionId = input.sessionId ?? `sess-${Date.now()}`;
    let kernelSession = null;
    try {
      kernelSession = this.opts.kernel?.session(sessionId) ?? null;
      kernelSession?.startTurn(input.message, input.mode ?? "build");
    } catch {
      kernelSession = null;
    }
    if (this.aborts.has(sessionId)) {
      throw new Error("\u8BE5\u4F1A\u8BDD\u5DF2\u6709\u56DE\u590D\u6B63\u5728\u751F\u6210\uFF0C\u8BF7\u5148\u505C\u6B62\u6216\u7B49\u5F85\u672C\u8F6E\u7ED3\u675F");
    }
    const llm = this.opts.getLlm?.(sessionId) ?? this.opts.llm;
    const chunks = [];
    const batcher = new StreamChunkBatcher((batch) => {
      chunks.push(batch);
      if (sink)
        for (const c of batch.chunks)
          sink(c);
    });
    const pipeline = createOutputPipeline({
      filterOutput: this.opts.filterOutput,
      kernelSession,
      onChunk: (item) => batcher.push(item)
    });
    const emit = (type, data) => {
      if (type === "chunk" || type === "reasoning") {
        const text = data?.text;
        const raw = typeof text === "string" ? text : typeof data === "string" ? data : JSON.stringify(data);
        pipeline.push(type, raw);
        return;
      }
      if (type !== "heartbeat")
        pipeline.flushBoundary();
      const content = typeof data === "string" ? data : JSON.stringify(data);
      batcher.push({ content, meta: { type } });
      if (kernelSession) {
        try {
          const payload = typeof data === "object" && data !== null ? data : {};
          switch (type) {
            case "tool_start":
              kernelSession.toolCall(String(payload.toolCallId ?? ""), String(payload.toolName ?? ""), payload.args);
              break;
            case "tool":
              kernelSession.toolResult(String(payload.toolCallId ?? ""), String(payload.toolName ?? ""), payload.result ?? { ok: false, error: "missing-result" }, payload.args);
              break;
            case "progress":
              kernelSession.progress(String(payload.note ?? ""), payload);
              break;
            case "steer": {
              const items = Array.isArray(payload.items) ? payload.items : [];
              for (const item of items) {
                const it = item ?? {};
                kernelSession.steer(String(it.text ?? ""), {
                  ...typeof it.id === "string" ? { steerId: it.id } : {},
                  ...typeof it.kind === "string" ? { kind: it.kind } : {},
                  ...typeof it.fromName === "string" ? { fromName: it.fromName } : {}
                });
              }
              break;
            }
            case "error":
              kernelSession.error(String(payload.message ?? payload.note ?? "unknown error"));
              break;
            case "done":
              kernelSession.endTurn(payload.status ?? "error", String(payload.reason ?? ""), typeof payload.finalText === "string" ? payload.finalText : "", payload.usage ?? {
                rounds: 0,
                toolCalls: 0,
                totalTokens: 0,
                wallClockMs: 0
              });
              break;
            default:
              break;
          }
        } catch {
        }
      }
    };
    if (!llm) {
      const reason2 = "LLM \u672A\u914D\u7F6E\uFF1A\u8BF7\u5728\u300C\u8BBE\u7F6E \xB7 \u4F9B\u5E94\u5546\u300D\u586B\u5199\u914D\u7F6E\uFF0C\u5E76\u8BBE\u7F6E\u73AF\u5883\u53D8\u91CF LOOPSOAR_API_KEY \u540E\u91CD\u542F";
      emit("error", reason2);
      batcher.flushNow();
      batcher.close();
      return {
        status: "error",
        reason: reason2,
        finalText: "",
        usage: { rounds: 0, toolCalls: 0, totalTokens: 0, wallClockMs: 0 },
        chunks,
        claims: []
      };
    }
    const segments = buildSystemSegments({
      name: agent?.name ?? "Loopsoar",
      role: agent?.role ?? "\u672C\u5730 AI Agent",
      volatile: ""
    });
    const rulesText = this.opts.getSystemRules?.(sessionId) ?? "";
    const stableContent = rulesText.trim() ? `${segments.stable}

${rulesText}` : segments.stable;
    const stableKey = `${agent?.name ?? "Loopsoar"}\0${agent?.role ?? "\u672C\u5730 AI Agent"}\0${rulesText}`;
    const previousStable = this.stableSegments.get(sessionId);
    let stableChanged = false;
    if (previousStable && previousStable.key === stableKey) {
      assertStableUnchanged(previousStable.stable, stableContent);
    } else {
      stableChanged = Boolean(previousStable);
    }
    this.stableSegments.set(sessionId, { key: stableKey, stable: stableContent });
    this.opts.onStableSegment?.({ sessionId, changed: stableChanged, length: stableContent.length });
    const memoryText = this.opts.getMemoryFor?.(input.message, sessionId) ?? "";
    const skillText = this.opts.getSkillPrompt?.(input.message) ?? "";
    let turnHookText = "";
    if (this.opts.onTurnStart) {
      try {
        const hook = await this.opts.onTurnStart({ sessionId, userText: input.message });
        turnHookText = hook?.promptAppend?.trim() ? hook.promptAppend : "";
      } catch {
      }
    }
    const extensionText = [this.opts.getExtensionPrompt?.(sessionId) ?? "", turnHookText].filter((text) => text.trim()).join("\n\n");
    let soulDecision = null;
    let soulBlocked = null;
    let soulQuestText = "";
    let soulQuestTerms = [];
    let soulPraxisText = "";
    if (this.opts.soulEnabled?.() !== false) {
      try {
        soulDecision = decide(input.message);
        soulBlocked = blockedBySoul(soulDecision);
        if (shouldQuest(soulDecision, false)) {
          const qs = planQueries(this.opts.getSoulGaps?.() ?? {}, 4);
          soulQuestText = questDirective(qs);
          soulQuestTerms = questEntryTerms(qs.map((query) => query.term), input.message);
        }
        let praxisSummary = null;
        try {
          const cfg = this.opts.getSoulPraxis?.();
          if (cfg && (cfg.cards?.length ?? 0) > 0 && (cfg.hypotheses?.length ?? 0) > 0) {
            const out = runPraxis({
              cards: cfg.cards ?? [],
              hypotheses: cfg.hypotheses ?? [],
              ledger: this.opts.getSoulPraxisLedger?.()
            });
            soulPraxisText = praxisDirective(out);
            try {
              this.opts.setSoulPraxisLedger?.(out.ledger);
            } catch (err) {
              this.opts.loopDebug?.("soul-praxis-ledger-save", err instanceof Error ? err.message : String(err));
            }
            praxisSummary = {
              rules: out.results.map((r) => ({
                expr: r.expr,
                verdict: r.verdict,
                evidence: r.evidence.length,
                counterexamples: r.counterexamples.length,
                confidence: out.ledger[r.expr.replace(/\s+/g, "")]?.confidence ?? null
              })),
              rejected: out.rejected.length
            };
          }
        } catch (err) {
          soulPraxisText = "";
          praxisSummary = null;
          this.opts.loopDebug?.("soul-praxis-error", err instanceof Error ? err.message : String(err));
        }
        emit("progress", {
          // 气泡里只放一行短标签（「寒暄 · 不改动工具面」）；完整判断留在 soulExplain（日志/悬停）。
          note: shortExplain(soulDecision),
          soulExplain: explain(soulDecision),
          soul: {
            // 没改动工具面的判断（寒暄/自省）属于审计信息，聊天界面不必播报；
            // 事件日志已经完整记录（kernel progress），想看随时能查。
            quiet: soulDecision.stages.length === 0,
            mode: soulDecision.mode,
            stages: soulDecision.stages,
            blocked: soulBlocked ? soulBlocked.size : 0,
            quest: shouldQuest(soulDecision, false),
            praxis: praxisSummary,
            acceptance: soulDecision.acceptance,
            acceptanceNote: soulDecision.acceptanceNote,
            confidence: soulDecision.confidence,
            basis: soulDecision.basis
          }
        });
      } catch (err) {
        soulDecision = null;
        soulBlocked = null;
        soulQuestText = "";
        soulPraxisText = "";
        this.opts.loopDebug?.("soul-decide-error", err instanceof Error ? err.message : String(err));
      }
    }
    const requestNow = Date.now();
    const soulAcceptanceText = soulDecision?.acceptance ? [
      "\u3010\u9A8C\u6536\u6807\u51C6\u3011\u8FD9\u4E00\u8F6E\u4EA4\u4ED8\u5FC5\u987B\u6EE1\u8DB3\u4E0B\u9762\u8FD9\u51E0\u6761\uFF08\u6536\u675F\u524D\u6211\u4F1A\u636E\u6B64\u6838\u5BF9\uFF1B\u505A\u4E0D\u5230\u5C31\u76F4\u8BF4\u54EA\u6761\u6CA1\u505A\u5230\uFF0C\u4E0D\u8981\u542B\u7CCA\uFF09\uFF1A",
      soulDecision.acceptance
    ].join("\n") : "";
    const volatileContent = [
      currentWallClockLine(requestNow),
      segments.volatile,
      memoryText,
      skillText,
      extensionText,
      soulAcceptanceText,
      soulPraxisText,
      soulQuestText
    ].filter((t) => t.trim()).join("\n\n");
    const rawHistory = (this.opts.getHistory?.(sessionId) ?? []).map((m) => ({
      role: m.role,
      content: withWallClockPrefix(m.content, m.ts)
    }));
    const configuredWindow = this.opts.getContextWindow?.();
    const contextWindow = configuredWindow && configuredWindow > 0 ? configuredWindow : 128e3;
    const compressRatio = Math.min(0.9, Math.max(0.4, this.opts.getContextCompressRatio?.() ?? 0.75));
    const targetRatio = Math.max(0.35, compressRatio - 0.2);
    const userText = `${withWallClockPrefix(input.message, requestNow)}

${volatileContent}`;
    const attachment = imageAttachmentParts(input.message, this.opts.readImageAttachment);
    for (const skipped of attachment.skipped) {
      emit("progress", { note: `\u56FE\u7247\u9644\u4EF6\u672A\u53D1\u9001\uFF08${skipped.reason}\uFF09\uFF1A${skipped.path}` });
    }
    const turn = assembleTurn({
      stableContent,
      history: rawHistory,
      userText,
      attachment: { parts: attachment.parts },
      contextWindow,
      compressRatio,
      targetRatio,
      onCompact: (info) => {
        emit("progress", {
          note: info.summary || `\u4E0A\u4E0B\u6587\u538B\u7F29\uFF1A${info.beforeTokens} \u2192 ${info.afterTokens} tokens`,
          compressed: true,
          dropped: info.dropped,
          beforeTokens: info.beforeTokens,
          afterTokens: info.afterTokens
        });
        if (info.unstoppable) {
          emit("progress", {
            note: `\u8FD1\u671F\u6D88\u606F\u81EA\u8EAB\u5DF2\u8D85\u51FA\u4E0A\u4E0B\u6587\u9884\u7B97\uFF08${info.beforeTokens} tokens / \u7A97\u53E3 ${contextWindow}\uFF09\uFF0C\u65E0\u6CD5\u518D\u538B\u7F29\uFF1B\u5EFA\u8BAE /compact \u6216\u65B0\u5EFA\u4F1A\u8BDD`,
            contextOverBudget: true
          });
        }
      }
    });
    const messages = turn.messages;
    const controller = new AbortController();
    if (input.signal && typeof input.signal.addEventListener === "function") {
      if (input.signal.aborted)
        controller.abort();
      else
        input.signal.addEventListener("abort", () => controller.abort(), { once: true });
    }
    this.aborts.set(sessionId, controller);
    const steers = new SteerBus();
    this.steerBuses.set(sessionId, steers);
    const pauseGate = createPauseGate();
    this.pauseGates.set(sessionId, pauseGate);
    const resolvedAllowlist = this.opts.getToolAllowlist?.(input.mode, sessionId, userText) ?? this.opts.toolAllowlist;
    const executor = new InternalToolExecutor({
      registry,
      sandbox,
      toolAllowlist: resolvedAllowlist,
      onPermissionRequest: this.opts.onPermissionRequest,
      permissionPolicy: this.opts.permissionPolicy,
      permBus: this.permBus,
      platform,
      agentId: agent?.name ?? "loopsoar",
      sessionId,
      resolveWorkspaceRoot: this.opts.resolveWorkspaceRoot,
      sensitiveAlwaysConfirm: this.opts.sensitiveAlwaysConfirm,
      guardToolCall: this.opts.guardToolCall,
      beforeTool: this.opts.beforeTool,
      afterTool: this.opts.afterTool,
      autoConfirm: input.autonomous === true
    });
    let outcome = "error";
    let reason = "\u5F15\u64CE\u672A\u8FD0\u884C";
    let finalText = "";
    let usage = { rounds: 0, toolCalls: 0, totalTokens: 0, wallClockMs: 0 };
    let claims = [];
    let soulVerify = null;
    try {
      const toolList = (registry ? registry.toolSchemas(resolvedAllowlist).map((s) => ({
        name: s.function.name,
        description: s.function.description,
        parameters: s.function.parameters
      })) : []).filter((tool) => !soulBlocked || !soulBlocked.has(tool.name));
      const surfaceNow = toolList.map((tool) => tool.name);
      const previousSurface = this.toolSurfaces.get(sessionId);
      const surfaceDiff = previousSurface ? diffToolSurface(previousSurface, surfaceNow) : { added: [], removed: [], changed: false };
      const surfaceNote = toolSurfaceNote(surfaceDiff);
      this.toolSurfaces.set(sessionId, surfaceNow);
      if (surfaceDiff.changed) {
        emit("progress", {
          note: `\u5DE5\u5177\u9762\u53D8\u5316\uFF1A-${surfaceDiff.removed.length} +${surfaceDiff.added.length}\uFF08\u5DF2\u544A\u77E5\u6A21\u578B\uFF09`,
          toolSurface: { added: surfaceDiff.added, removed: surfaceDiff.removed }
        });
      }
      const soulGatedExecutor = soulBlocked ? {
        invoke: async (toolCall) => {
          if (soulBlocked.has(toolCall.name)) {
            return {
              ok: false,
              content: `[\u5668\u9B42] \u672C\u8F6E\u6CA1\u5F00\u300C${toolCall.name}\u300D\u6240\u5C5E\u7684\u90A3\u4E00\u8DEF\uFF0C\u672C\u6B21\u8C03\u7528\u88AB\u62D2\u7EDD`,
              error: "soul-stage-denied"
            };
          }
          return executor.invoke(toolCall);
        }
      } : executor;
      const agentLimits = this.opts.getAgentLimits?.() ?? {};
      const soulReview = createSoulReview({
        decision: soulDecision,
        hasPlatform: Boolean(platform),
        onError: (note) => emit("progress", { note })
      });
      const platformRef = platform;
      const verifyRound = soulReview && (soulReview.needed || platformRef) ? async (info) => {
        const soulVerdict = soulReview.check(info);
        if (soulVerdict)
          return soulVerdict;
        if (!platformRef)
          return { ok: true };
        try {
          const findings = await auditClaims(info.finalText, (p) => platformRef.fs.exists(p));
          const suspicious = findings.filter((f) => f.verified && !f.exists && f.reason !== "\u8DF3\u8FC7 URL/\u57DF\u540D\u6B8B\u7247");
          if (suspicious.length === 0 || info.usedAnyTool)
            return { ok: true };
          const paths = suspicious.slice(0, 3).map((f) => f.path).join("\u3001");
          return { ok: false, note: `\u7B2C ${info.round} \u8F6E\u58F0\u79F0\u7684\u6587\u4EF6\u4E0D\u5B58\u5728\uFF1A${paths}` };
        } catch (err) {
          emit("progress", {
            note: `\u58F0\u79F0\u6838\u9A8C\u5F02\u5E38\uFF08\u672C\u8F6E\u5DF2\u8DF3\u8FC7\uFF09\uFF1A${err instanceof Error ? err.message : String(err)}`
          });
          return { ok: true };
        }
      } : void 0;
      const loopInput = {
        // 器魂建议：拿到此刻的真实积压才说，拿不到就什么都不说（默认空）。
        ...this.opts.getSoulSignals && this.opts.soulEnabled?.() !== false ? {
          // 循环实测的上下文比例优先于壳层估计：它才是真实用量。
          advice: ({ contextRatio }) => decideAdvice({
            ...this.opts.getSoulSignals(),
            ...contextRatio !== void 0 ? { contextRatio } : {}
          })
        } : {},
        llm,
        tools: () => toolList,
        executeTool: soulGatedExecutor,
        limits: {
          maxRounds: agentLimits.maxRounds,
          maxToolCalls: agentLimits.maxToolCalls
        },
        repeatToolWarnAt: agentLimits.repeatToolWarnAt,
        repeatToolStopAt: agentLimits.repeatToolStopAt,
        budget: { rounds: 0, toolCalls: 0, totalTokens: 0, wallClockMs: 0 },
        sink: (event) => {
          if (event.type === "done")
            return;
          emit(event.type, event.data);
          if (event.type === "tool_start") {
            const data = event.data;
            if (data?.toolName)
              this.opts.onToolCall?.(data.toolName, sessionId);
          }
          if (event.type === "tool") {
            const data = event.data;
            if (data?.toolName && data.result) {
              this.opts.onToolResult?.({
                toolName: data.toolName,
                sessionId,
                ok: data.result.ok === true,
                ...data.result.error ? { error: data.result.error } : {},
                ...data.args ? { args: data.args } : {}
              });
            }
          }
        },
        // 工具面提示插在用户消息之前（先读环境再读指令），位置固定 → 不改动历史前缀。
        messages: surfaceNote ? [...messages.slice(0, -1), { role: "user", content: surfaceNote }, messages[messages.length - 1]] : messages,
        // 视觉能力明确为 false 时才丢弃工具图片；未知能力仍尝试发送（很多自定义供应商不填能力表）。
        ...this.opts.getModelVision?.() === false ? { toolImages: false } : {},
        // loop 内上下文压缩：工具轮会在一轮对话里堆大量工具结果，必须每轮请求前检测。
        // 即使模型能力表没填窗口也传兜底窗口，保证压缩真的在 loop 里运行。
        context: { windowTokens: contextWindow, triggerRatio: compressRatio, targetRatio },
        reasoningEffort: input.reasoningEffort,
        maxTokens: this.opts.getMaxOutputTokens?.(),
        steers,
        signal: controller.signal,
        pauseGate,
        // 只读工具同批并行（一批 3 个 file_read 不再排队等 IO）；写/终端/网络/浏览器仍是屏障。
        toolConcurrency: (call) => isConcurrencySafeTool(registry, call.name),
        ...this.opts.spillToolResult ? {
          spillToolResult: (input2) => this.opts.spillToolResult({ ...input2, sessionId })
        } : {},
        maxParallelTools: 4,
        verifyRound,
        debug: this.opts.loopDebug
      };
      const loopOutcome = this.opts.runLoop ? await this.opts.runLoop({ ...loopInput, sessionId }) : await runToolLoop(loopInput);
      this.opts.loopDebug?.("outcome", {
        status: loopOutcome.status,
        reason: loopOutcome.reason,
        finalTextLen: loopOutcome.finalText.length,
        rounds: loopOutcome.usage?.rounds,
        toolCalls: loopOutcome.usage?.toolCalls,
        totalTokens: loopOutcome.usage?.totalTokens,
        wallClockMs: loopOutcome.usage?.wallClockMs
      });
      outcome = loopOutcome.status;
      reason = loopOutcome.status === "aborted" ? "\u7528\u6237\u5DF2\u505C\u6B62\u672C\u8F6E\u751F\u6210" : loopOutcome.reason;
      finalText = loopOutcome.finalText;
      if (this.opts.filterOutput !== false && finalText)
        finalText = applyOutputFilter(finalText);
      if (!finalText.trim()) {
        finalText = outcome === "done" ? "\uFF08\u6A21\u578B\u6CA1\u6709\u8FD4\u56DE\u6587\u672C\u5185\u5BB9\uFF1A\u4E0A\u6E38\u53EF\u80FD\u5F02\u5E38\uFF0C\u5DF2\u81EA\u52A8\u91CD\u8BD5\u4E00\u6B21\u4ECD\u4E3A\u7A7A\u3002\u8BF7\u518D\u6B21\u53D1\u9001\u6216\u5207\u6362\u6A21\u578B/\u4F9B\u5E94\u5546\u3002\uFF09" : outcome === "aborted" ? "\uFF08\u5DF2\u505C\u6B62\uFF09" : `\uFF08\u4EFB\u52A1\u672A\u5B8C\u6210\uFF1A${reason}\uFF09`;
      }
      usage = loopOutcome.usage;
      if (platform && finalText && outcome !== "aborted") {
        try {
          const findings = await auditClaims(finalText, (p) => platform.fs.exists(p));
          claims = findings.filter((f) => f.verified && !f.exists && f.reason !== "\u8DF3\u8FC7 URL/\u57DF\u540D\u6B8B\u7247");
        } catch (err) {
          emit("progress", { note: `\u58F0\u79F0\u6838\u9A8C\u5F02\u5E38\uFF08\u5DF2\u8DF3\u8FC7\uFF09\uFF1A${err instanceof Error ? err.message : String(err)}` });
        }
      }
      if (soulReview && finalText && outcome !== "aborted")
        soulVerify = soulReview.snapshot(finalText);
    } catch (err) {
      if (controller.signal.aborted) {
        outcome = "aborted";
        reason = "\u7528\u6237\u5DF2\u505C\u6B62\u672C\u8F6E\u751F\u6210";
        if (!finalText.trim())
          finalText = "\uFF08\u5DF2\u505C\u6B62\uFF09";
      } else {
        reason = `\u7F16\u6392\u5F02\u5E38\uFF1A${err instanceof Error ? err.message : String(err)}`;
        emit("error", reason);
      }
    } finally {
      if (this.aborts.get(sessionId) === controller)
        this.aborts.delete(sessionId);
      if (this.pauseGates.get(sessionId) === pauseGate)
        this.pauseGates.delete(sessionId);
      pipeline.flushAll();
      batcher.flushNow();
      emit("done", { status: outcome, reason, finalText, usage, claims, ...soulVerify ? { verify: soulVerify } : {} });
      batcher.close();
      reportQuestOutcome({
        terms: soulQuestTerms,
        ok: soulVerify?.ok,
        outcome,
        ...this.opts.onSoulQuestOutcome ? { onOutcome: this.opts.onSoulQuestOutcome } : {},
        onError: (message) => this.opts.loopDebug?.("soul-quest-outcome", message)
      });
    }
    const result = { status: outcome, reason, finalText, usage, chunks, claims };
    try {
      this.opts.onTurnEnd?.({ sessionId, userText: input.message, result });
    } catch {
    }
    try {
      this.opts.onTurnComplete?.({ sessionId, userText: input.message, result });
    } catch {
    }
    return result;
  }
  /**
   * 投递一条运行中引导：进入该会话的 SteerBus，模型在下一个轮次边界注入。
   * 返回结构化结果供 UI 区分「已投递」/「排队等下一轮」（no-running/full 保留待发卡）。
   */
  steer(sessionId, text, steerId) {
    const trimmed = text.trim();
    const id = steerId?.trim() || `steer-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    if (!trimmed)
      return { accepted: false, steerId: id, reason: "empty" };
    const fallbackId = this.steerBuses.size === 1 ? [...this.steerBuses.keys()][0] : void 0;
    const target = sessionId && this.steerBuses.has(sessionId) ? sessionId : fallbackId ?? "";
    const bus = target ? this.steerBuses.get(target) : void 0;
    if (!bus)
      return { accepted: false, steerId: id, reason: "no-running" };
    const result = bus.push({ id, text: trimmed, kind: "user", createdAt: Date.now() });
    if (result === "full")
      return { accepted: false, steerId: id, reason: "full" };
    try {
      this.opts.kernel?.session(target)?.steer(trimmed, { steerId: id, kind: "user" });
    } catch {
    }
    return { accepted: true, steerId: id };
  }
  /** 撤销一条尚未注入的引导（待发卡的「修改 / 撤销删除」）；返回是否确实撤销。 */
  steerCancel(sessionId, steerId) {
    const fallbackId = this.steerBuses.size === 1 ? [...this.steerBuses.keys()][0] : void 0;
    const target = sessionId && this.steerBuses.has(sessionId) ? sessionId : fallbackId ?? "";
    const bus = target ? this.steerBuses.get(target) : void 0;
    if (!bus || !steerId.trim())
      return false;
    return bus.take(steerId) !== void 0;
  }
  /** 当前挂起确认数（界面状态条/测试用）。 */
  pendingPermissionCount() {
    return this.permBus.size;
  }
  /**
   * 挂起确认的完整快照（重连/新端接入用）。
   *
   * 为什么必须有：窗口刷新、独立小窗打开、移动端连上时，用户的确认弹窗已经"消失"，
   * 而工具调用仍在等——没有这个接口，用户只能等超时（等一个自己从没看见的弹窗）。
   */
  pendingPermissions() {
    return this.permBus.pending();
  }
};

// packages/mobile-terminal/dist/execEngine.js
var import_node_child_process5 = require("node:child_process");
var import_promises2 = __toESM(require("node:fs/promises"), 1);
var import_node_os = __toESM(require("node:os"), 1);
var import_node_path4 = __toESM(require("node:path"), 1);

// packages/mobile-terminal/dist/env_const.js
var DEFAULT_PATH_PLACEHOLDER = "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";

// packages/mobile-terminal/dist/env.js
var SENSITIVE_ENV_NAME_RE = /(?:API_?KEY|ACCESS_?KEY|AUTH_?TOKEN|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|PRIVATE_?KEY)/i;
var ALLOWED_ENV_NAMES = new Set([
  // POSIX
  "PATH",
  "HOME",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TERM",
  "TMPDIR",
  "TZ",
  "USER",
  "LOGNAME",
  "SHELL",
  // Windows
  "SystemRoot",
  "windir",
  "COMSPEC",
  "PATHEXT",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "TEMP",
  "TMP",
  "NUMBER_OF_PROCESSORS",
  "PROCESSOR_ARCHITECTURE"
].map((k) => k.toLowerCase()));
var DEFAULT_EXEC_PATH = DEFAULT_PATH_PLACEHOLDER;
function buildExecEnv(opts = {}) {
  const out = {};
  const base = opts.base ?? {};
  for (const [key, value] of Object.entries(base)) {
    if (value === void 0)
      continue;
    if (!ALLOWED_ENV_NAMES.has(key.toLowerCase()))
      continue;
    if (isSensitiveEnvName(key))
      continue;
    out[key] = value;
  }
  for (const [key, value] of Object.entries(opts.initEnv ?? {})) {
    if (!key || isSensitiveEnvName(key))
      continue;
    if (value === void 0)
      continue;
    out[key] = value;
  }
  for (const [key, value] of Object.entries(opts.extra ?? {})) {
    if (!key || value === void 0)
      continue;
    if (isSensitiveEnvName(key))
      continue;
    out[key] = value;
  }
  if (!out.PATH && !out.Path)
    out.PATH = DEFAULT_EXEC_PATH;
  return out;
}
function isSensitiveEnvName(name) {
  if (!name)
    return true;
  if (name.toUpperCase().startsWith("LOOPSOAR_"))
    return true;
  return SENSITIVE_ENV_NAME_RE.test(name);
}

// packages/mobile-terminal/dist/languages.js
var import_node_child_process2 = require("node:child_process");
var import_node_fs = __toESM(require("node:fs"), 1);
var import_node_path2 = __toESM(require("node:path"), 1);
var LANGUAGE_PROBE_TIMEOUT_MS = 3e3;
var LANGUAGE_PROBE_CACHE_TTL_MS = 6e4;
var BASE_LANGUAGE_RUNTIMES = [
  {
    key: "node",
    label: "Node.js",
    command: "node",
    probeArgs: ["--version"],
    execArgs: (filePath) => [filePath],
    fileExtension: ".mjs",
    encoding: "utf-8",
    initEnv: { NODE_NO_WARNINGS: "1" },
    suggestion: "\u8BF7\u5B89\u88C5 Node.js\uFF0C\u6216\u6539\u7528 python3",
    priority: 10
  },
  {
    key: "python3",
    label: "Python 3",
    command: "python3",
    probeArgs: ["--version"],
    execArgs: (filePath) => [filePath],
    fileExtension: ".py",
    encoding: "utf-8",
    initEnv: {
      PYTHONUNBUFFERED: "1",
      PYTHONIOENCODING: "utf-8",
      PYTHONDONTWRITEBYTECODE: "1"
    },
    suggestion: "\u8BF7\u5B89\u88C5 python3\uFF0C\u6216\u6539\u7528 node",
    priority: 20
  }
];
function resolveCommandPath(command, env = process.env) {
  if (!command)
    return void 0;
  if (command.includes("/") || command.includes("\\"))
    return command;
  const rawPath = env.PATH ?? env.Path ?? "";
  const sep = process.platform === "win32" ? ";" : ":";
  const exts = process.platform === "win32" ? (env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";") : [""];
  for (const dir of rawPath.split(sep)) {
    if (!dir)
      continue;
    for (const ext of exts) {
      const candidate = import_node_path2.default.join(dir, command + ext);
      try {
        if (import_node_fs.default.statSync(candidate).isFile())
          return candidate;
      } catch {
      }
    }
  }
  return void 0;
}
function hasExecBit(file) {
  if (process.platform === "win32")
    return true;
  try {
    return (import_node_fs.default.statSync(file).mode & 73) !== 0;
  } catch {
    return false;
  }
}
var POSIX_SHELL_CANDIDATES = ["/system/bin/sh", "/bin/sh", "/usr/bin/sh"];
function pickPosixShell() {
  for (const candidate of POSIX_SHELL_CANDIDATES) {
    try {
      if (import_node_fs.default.statSync(candidate).isFile())
        return candidate;
    } catch {
    }
  }
  return "sh";
}
function resolveRuntimeInvocation(runtime, args, env = process.env) {
  const resolvedPath = resolveCommandPath(runtime.command, env);
  if (process.platform === "win32" || !resolvedPath) {
    return { command: runtime.command, args, viaShell: false, ...resolvedPath ? { resolvedPath } : {} };
  }
  if (hasExecBit(resolvedPath)) {
    return { command: resolvedPath, args, viaShell: false, resolvedPath };
  }
  return { command: pickPosixShell(), args: [resolvedPath, ...args], viaShell: true, resolvedPath };
}
async function defaultLanguageProbe(runtime, env) {
  return new Promise((resolve) => {
    let stderr = "";
    let child;
    const invocation = resolveRuntimeInvocation(runtime, runtime.probeArgs, env);
    try {
      child = (0, import_node_child_process2.spawn)(invocation.command, invocation.args, {
        env,
        stdio: ["ignore", "ignore", "pipe"],
        windowsHide: true,
        timeout: LANGUAGE_PROBE_TIMEOUT_MS
      });
    } catch (err) {
      resolve({ ok: false, reason: err instanceof Error ? err.message : String(err) });
      return;
    }
    child.stderr?.on("data", (chunk) => {
      if (stderr.length < 2e3)
        stderr += chunk.toString("utf8");
    });
    child.on("error", (err) => {
      resolve({ ok: false, reason: err.code ? `${err.code}` : err.message });
    });
    child.on("close", (code, signal) => {
      if (code === 0) {
        resolve({ ok: true });
        return;
      }
      if (signal) {
        resolve({ ok: false, reason: "\u63A2\u6D4B\u8D85\u65F6\u6216\u88AB\u6740" });
        return;
      }
      resolve({ ok: false, reason: `\u9000\u51FA\u7801 ${code}${stderr.trim() ? "\uFF1A" + stderr.trim().slice(0, 200) : ""}` });
    });
  });
}
var LanguageRuntimeRegistry = class {
  runtimes;
  baseEnv;
  probe;
  cacheTtlMs;
  now;
  cache = /* @__PURE__ */ new Map();
  constructor(opts = {}) {
    this.baseEnv = opts.baseEnv ?? process.env;
    this.cacheTtlMs = opts.cacheTtlMs ?? LANGUAGE_PROBE_CACHE_TTL_MS;
    this.now = opts.now ?? Date.now;
    this.runtimes = (opts.runtimes ?? BASE_LANGUAGE_RUNTIMES).map((r) => ({ ...r }));
    this.probe = opts.probe ?? ((runtime) => defaultLanguageProbe(runtime, this.baseEnv));
  }
  /** 注册（或覆盖同 key）一个运行时；引擎不感知具体语言。 */
  register(runtime) {
    const index = this.runtimes.findIndex((r) => r.key === runtime.key);
    if (index >= 0)
      this.runtimes[index] = { ...runtime };
    else
      this.runtimes.push({ ...runtime });
    this.cache.delete(runtime.key);
  }
  unregister(key) {
    const index = this.runtimes.findIndex((r) => r.key === key);
    if (index < 0)
      return false;
    this.runtimes.splice(index, 1);
    this.cache.delete(key);
    return true;
  }
  list() {
    return this.runtimes.slice();
  }
  get(key) {
    return this.runtimes.find((r) => r.key === key);
  }
  async detect(key) {
    const runtime = this.get(key);
    if (!runtime) {
      return { key, label: key, command: "", available: false, reason: `\u672A\u6CE8\u518C\u7684\u8FD0\u884C\u65F6\uFF1A${key}`, suggestion: this.availableKeys() };
    }
    const cached = this.cache.get(key);
    if (cached && this.now() - cached.at < this.cacheTtlMs)
      return cached.result;
    const result = await this.probe(runtime);
    const availability = {
      key: runtime.key,
      label: runtime.label,
      command: runtime.command,
      available: result.ok,
      ...result.ok ? {} : { reason: result.reason ?? "\u4E0D\u53EF\u7528", suggestion: runtime.suggestion }
    };
    this.cache.set(key, { at: this.now(), result: availability });
    return availability;
  }
  async detectAll() {
    return Promise.all(this.runtimes.map((r) => this.detect(r.key)));
  }
  async available() {
    const list = await this.detectAll();
    const keys = new Set(list.filter((x) => x.available).map((x) => x.key));
    return this.runtimes.filter((r) => keys.has(r.key)).sort((a, b) => a.priority - b.priority);
  }
  availableKeys() {
    return this.runtimes.length ? `\u53EF\u7528\u8FD0\u884C\u65F6\uFF1A${this.runtimes.map((r) => r.key).join(", ")}` : "\u5F53\u524D\u65E0\u5DF2\u6CE8\u518C\u8FD0\u884C\u65F6";
  }
  clearCache() {
    this.cache.clear();
  }
};
function createLanguageRuntimeRegistry(opts = {}) {
  return new LanguageRuntimeRegistry(opts);
}

// packages/mobile-terminal/dist/paths.js
var import_node_fs2 = __toESM(require("node:fs"), 1);
var import_node_path3 = __toESM(require("node:path"), 1);
var CwdError = class extends Error {
  code;
  constructor(code, message) {
    super(message);
    this.code = code;
    this.name = "CwdError";
  }
};
function isPathWithin(root, target) {
  const rel = import_node_path3.default.relative(import_node_path3.default.resolve(root), import_node_path3.default.resolve(target));
  return rel === "" || !rel.startsWith(".." + import_node_path3.default.sep) && rel !== ".." && !import_node_path3.default.isAbsolute(rel);
}
function resolveCwdWithin(rootDir, requested, fallback) {
  const rootReal = import_node_fs2.default.realpathSync(import_node_path3.default.resolve(rootDir));
  const target = requested ?? fallback ?? rootReal;
  const absolute = import_node_path3.default.isAbsolute(target) ? target : import_node_path3.default.resolve(rootReal, target);
  let real;
  try {
    real = import_node_fs2.default.realpathSync(absolute);
  } catch {
    throw new CwdError("cwd_missing", `cwd \u4E0D\u5B58\u5728\uFF1A${absolute}`);
  }
  let stat2;
  try {
    stat2 = import_node_fs2.default.statSync(real);
  } catch {
    throw new CwdError("cwd_missing", `cwd \u4E0D\u53EF\u8BBF\u95EE\uFF1A${absolute}`);
  }
  if (!stat2.isDirectory())
    throw new CwdError("cwd_not_directory", `cwd \u4E0D\u662F\u76EE\u5F55\uFF1A${absolute}`);
  if (!isPathWithin(rootReal, real))
    throw new CwdError("cwd_escape", `cwd \u8D8A\u754C\uFF08\u5FC5\u987B\u5728 ${rootReal} \u5185\uFF09\uFF1A${real}`);
  return real;
}
function resolveRootDir(rootDir) {
  const real = import_node_fs2.default.realpathSync(import_node_path3.default.resolve(rootDir));
  if (!import_node_fs2.default.statSync(real).isDirectory())
    throw new Error(`rootDir \u4E0D\u662F\u76EE\u5F55\uFF1A${rootDir}`);
  return real;
}

// packages/mobile-terminal/dist/processTree.js
var import_node_child_process3 = require("node:child_process");
async function killProcessTree(child) {
  const pid = child.pid;
  if (!pid)
    return;
  if (process.platform === "win32") {
    await new Promise((resolve) => {
      const killer = (0, import_node_child_process3.spawn)("taskkill", ["/pid", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true
      });
      killer.on("error", () => resolve());
      killer.on("close", () => resolve());
    });
    try {
      child.kill("SIGKILL");
    } catch {
    }
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
    return;
  } catch {
  }
  try {
    child.kill("SIGKILL");
  } catch {
  }
}

// packages/mobile-terminal/dist/shellProfiles.js
var import_node_child_process4 = require("node:child_process");
var BUILTIN_SHELL_KEY = "loopsoar";
var PROBE_TIMEOUT_MS = 3e3;
var PROBE_CACHE_TTL_MS = 6e4;
var PS1_SUPPRESS = { PS1: "", PS2: "", HISTFILE: "/dev/null" };
var PS_UTF8_PREAMBLE = "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8";
var BASE_SHELL_PROFILES = [
  {
    key: "loopsoar",
    label: "Loopsoar Shell",
    kind: "posix",
    // 不是可执行文件：探测恒为 available（见 detect() 对内置档的特判）
    command: "loopsoar",
    probeArgs: [],
    execArgs: (command) => ["-c", command],
    persistentArgs: [],
    lineEnding: "lf",
    encoding: "utf-8",
    shellSyntax: "posix",
    suggestion: "\u5185\u7F6E shell \u7531\u5E94\u7528\u81EA\u8EAB\u63D0\u4F9B\uFF0C\u6C38\u8FDC\u53EF\u7528",
    priority: 100,
    builtin: true
  },
  {
    key: "bash",
    label: "Bash",
    kind: "posix",
    command: "bash",
    probeArgs: ["--noprofile", "--norc", "-c", "exit 0"],
    execArgs: (command) => ["--noprofile", "--norc", "-c", command],
    persistentArgs: ["--noprofile", "--norc", "-i"],
    lineEnding: "lf",
    encoding: "utf-8",
    shellSyntax: "posix",
    initEnv: { ...PS1_SUPPRESS },
    suggestion: "\u53EF\u6539\u7528 sh \u6216 dash",
    priority: 10
  },
  {
    key: "zsh",
    label: "Zsh",
    kind: "posix",
    command: "zsh",
    probeArgs: ["-f", "-c", "exit 0"],
    execArgs: (command) => ["-f", "-c", command],
    persistentArgs: ["-f", "-i"],
    lineEnding: "lf",
    encoding: "utf-8",
    shellSyntax: "posix",
    initEnv: { ...PS1_SUPPRESS },
    suggestion: "\u53EF\u6539\u7528 bash",
    priority: 30
  },
  {
    key: "dash",
    label: "Dash",
    kind: "posix",
    command: "dash",
    probeArgs: ["-c", "exit 0"],
    execArgs: (command) => ["-c", command],
    persistentArgs: ["-i"],
    lineEnding: "lf",
    encoding: "utf-8",
    shellSyntax: "posix",
    initEnv: { ...PS1_SUPPRESS },
    suggestion: "\u53EF\u6539\u7528 sh \u6216 bash",
    priority: 35
  },
  {
    key: "sh",
    label: "POSIX sh",
    kind: "posix",
    command: "sh",
    probeArgs: ["-c", "exit 0"],
    execArgs: (command) => ["-c", command],
    persistentArgs: ["-i"],
    lineEnding: "lf",
    encoding: "utf-8",
    shellSyntax: "posix",
    initEnv: { ...PS1_SUPPRESS },
    suggestion: "\u53EF\u6539\u7528 bash",
    priority: 40
  },
  {
    key: "fish",
    label: "Fish",
    kind: "fish",
    command: "fish",
    probeArgs: ["--no-config", "-c", "exit 0"],
    execArgs: (command) => ["--no-config", "-c", command],
    persistentArgs: ["--no-config", "-i"],
    lineEnding: "lf",
    encoding: "utf-8",
    shellSyntax: "fish",
    initEnv: { fish_greeting: "" },
    suggestion: "\u53EF\u6539\u7528 bash \u6216 zsh",
    priority: 45
  },
  {
    key: "ksh",
    label: "Ksh",
    kind: "posix",
    command: "ksh",
    probeArgs: ["-c", "exit 0"],
    execArgs: (command) => ["-c", command],
    persistentArgs: ["-i"],
    lineEnding: "lf",
    encoding: "utf-8",
    shellSyntax: "posix",
    initEnv: { ...PS1_SUPPRESS },
    suggestion: "\u53EF\u6539\u7528 bash \u6216 dash",
    priority: 50
  },
  {
    key: "pwsh",
    label: "PowerShell 7+",
    kind: "windows",
    command: "pwsh",
    probeArgs: ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "exit 0"],
    execArgs: (command) => ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", `${PS_UTF8_PREAMBLE}; ${command}`],
    persistentArgs: ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "-"],
    lineEnding: "crlf",
    encoding: "utf-8",
    shellSyntax: "powershell",
    initInput: `${PS_UTF8_PREAMBLE}\r
`,
    initEnv: { POWERSHELL_TELEMETRY_OPTOUT: "1" },
    suggestion: "\u53EF\u6539\u7528 Windows PowerShell 5.1 \u6216 cmd",
    priority: 15
  },
  {
    key: "cmd",
    label: "Cmd",
    kind: "windows",
    command: "cmd.exe",
    probeArgs: ["/d", "/s", "/c", "exit 0"],
    execArgs: (command) => ["/d", "/s", "/c", quoteCmdArgs(command)],
    persistentArgs: ["/d", "/q", "/k"],
    lineEnding: "crlf",
    encoding: "gbk",
    verbatim: true,
    shellSyntax: "cmd",
    initEnv: {},
    suggestion: "Windows \u5BBF\u4E3B\u8BF7\u786E\u8BA4 COMSPEC \u6216 cmd.exe \u5728 PATH \u4E0A",
    priority: 20
  },
  {
    key: "powershell",
    label: "Windows PowerShell 5.1",
    kind: "windows",
    command: "powershell",
    probeArgs: ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "exit 0"],
    execArgs: (command) => ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", `${PS_UTF8_PREAMBLE}; ${command}`],
    persistentArgs: ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "-"],
    lineEnding: "crlf",
    encoding: "utf-8",
    shellSyntax: "powershell",
    initInput: `${PS_UTF8_PREAMBLE}\r
`,
    initEnv: {},
    suggestion: "\u53EF\u6539\u7528 pwsh 7+ \u6216 cmd",
    priority: 25
  }
];
var PROFILE_KEYS = BASE_SHELL_PROFILES.map((p) => p.key);
function quoteCmdArgs(value) {
  return `"${value.replace(/"/g, '\\"')}"`;
}
async function defaultShellProbe(profile, env) {
  return new Promise((resolve) => {
    let stderr = "";
    let child;
    try {
      child = (0, import_node_child_process4.spawn)(profile.command, profile.probeArgs, {
        env,
        stdio: ["ignore", "ignore", "pipe"],
        windowsHide: true,
        windowsVerbatimArguments: profile.verbatim === true,
        timeout: PROBE_TIMEOUT_MS
      });
    } catch (err) {
      resolve({ ok: false, reason: err instanceof Error ? err.message : String(err) });
      return;
    }
    child.stderr?.on("data", (chunk) => {
      if (stderr.length < 2e3)
        stderr += chunk.toString("utf8");
    });
    child.on("error", (err) => {
      resolve({ ok: false, reason: err.code ? `${err.code}` : err.message });
    });
    child.on("close", (code, signal) => {
      if (code === 0) {
        resolve({ ok: true });
        return;
      }
      if (signal) {
        resolve({ ok: false, reason: `\u63A2\u6D4B\u8D85\u65F6\u6216\u88AB\u6740\uFF08${PROBE_TIMEOUT_MS}ms\uFF09` });
        return;
      }
      const detail = stderr.trim() ? `\uFF1A${stderr.trim().slice(0, 200)}` : "";
      resolve({ ok: false, reason: `\u9000\u51FA\u7801 ${code}${detail}` });
    });
  });
}
var ShellProfileRegistry = class {
  definitions;
  baseEnv;
  probe;
  cacheTtlMs;
  now;
  cache = /* @__PURE__ */ new Map();
  constructor(opts = {}) {
    this.baseEnv = opts.baseEnv ?? process.env;
    this.cacheTtlMs = opts.cacheTtlMs ?? PROBE_CACHE_TTL_MS;
    this.now = opts.now ?? Date.now;
    this.definitions = BASE_SHELL_PROFILES.map((def) => ({
      ...def,
      ...opts.overrides?.[def.key] ?? {}
    }));
    this.probe = opts.probe ?? ((profile) => defaultShellProbe(profile, this.baseEnv));
  }
  /** 当前定义清单（含未探测者）。 */
  list() {
    return this.definitions.slice();
  }
  get(key) {
    const found = this.definitions.find((p) => p.key === key);
    if (!found)
      throw new Error(`\u672A\u77E5 shell profile\uFF1A${key}`);
    return found;
  }
  /** 单 profile 探测（带缓存）；从不抛错。 */
  async detect(key) {
    const cached = this.cache.get(key);
    if (cached && this.now() - cached.at < this.cacheTtlMs)
      return cached.result;
    const profile = this.get(key);
    if (profile.key === BUILTIN_SHELL_KEY) {
      const builtin = {
        key: profile.key,
        label: profile.label,
        command: profile.command,
        available: true
      };
      this.cache.set(key, { at: this.now(), result: builtin });
      return builtin;
    }
    const result = await this.probe(profile);
    const availability = {
      key: profile.key,
      label: profile.label,
      command: profile.command,
      available: result.ok,
      ...result.ok ? {} : { reason: result.reason ?? "\u4E0D\u53EF\u7528", suggestion: profile.suggestion }
    };
    this.cache.set(key, { at: this.now(), result: availability });
    return availability;
  }
  /** 全量探测（并发；每项独立失败）。 */
  async detectAll() {
    return Promise.all(this.definitions.map((p) => this.detect(p.key)));
  }
  /** 仅可用 profile（按 priority 排序）。 */
  async available() {
    const list = await this.detectAll();
    const keys = new Set(list.filter((x) => x.available).map((x) => x.key));
    return this.definitions.filter((p) => keys.has(p.key)).sort((a, b) => a.priority - b.priority);
  }
  /**
   * 默认 shell：baseEnv.SHELL 的 basename 命中且可用者优先；否则 priority 最小且可用者。
   * 一个都不可用返回 null（调用方给 UI 明确错误，不静默回退到硬编码 shell）。
   */
  async defaultProfile() {
    const avail = (await this.available()).filter((profile) => profile.builtin !== true);
    if (avail.length === 0)
      return null;
    const shellEnv = this.baseEnv.SHELL ?? this.baseEnv.ComSpec ?? this.baseEnv.COMSPEC;
    if (shellEnv) {
      const base = shellEnv.replace(/\\/g, "/").split("/").pop()?.replace(/\.exe$/i, "").toLowerCase();
      const matched = avail.find((p) => p.command.replace(/\\/g, "/").split("/").pop()?.replace(/\.exe$/i, "").toLowerCase() === base);
      if (matched)
        return matched;
    }
    return avail[0];
  }
  clearCache() {
    this.cache.clear();
  }
};
function createShellProfileRegistry(opts = {}) {
  return new ShellProfileRegistry(opts);
}

// packages/mobile-terminal/dist/text.js
var ANSI_RE = /\u001B(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007]*(?:\u0007|\u001B\\)|[@-_])/g;
function stripAnsi(text) {
  return text.replace(ANSI_RE, "");
}
function normalizeTerminalText(text) {
  return stripAnsi(text).replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
}
var TERMINAL_MAX_LINES = 5e3;
function limitLines(text, maxLines = TERMINAL_MAX_LINES) {
  if (maxLines <= 0)
    return "";
  const lines = text.split("\n");
  if (lines.length <= maxLines)
    return text;
  return lines.slice(lines.length - maxLines).join("\n");
}
function createOutputDecoder(encoding) {
  const label = encoding === "gbk" ? "gbk" : "utf-8";
  let decoder;
  try {
    decoder = new TextDecoder(label, { fatal: false });
  } catch {
    throw new Error(`\u5F53\u524D Node \u4E0D\u652F\u6301 "${label}" \u89E3\u7801\uFF08\u9700\u8981 full ICU\uFF09\uFF1B\u8BF7\u6539\u7528 utf-8 \u6216\u5347\u7EA7 Node`);
  }
  return {
    decode(chunk) {
      if (typeof chunk === "string")
        return chunk;
      const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
      return decoder.decode(bytes, { stream: true });
    },
    flush() {
      return decoder.decode();
    }
  };
}

// packages/mobile-terminal/dist/execEngine.js
var ExecEngineError = class extends Error {
  code;
  suggestion;
  constructor(code, message, suggestion) {
    super(message);
    this.code = code;
    this.suggestion = suggestion;
    this.name = "ExecEngineError";
  }
};
var MAX_TIMEOUT_MS = 10 * 60 * 1e3;
var MAX_CODE_CHARS = 2e5;
var ExecEngine = class {
  rootDir;
  shells;
  languages;
  baseEnv;
  defaultTimeoutMs;
  maxOutputChars;
  maxCaptureBytes;
  spill;
  spawnImpl;
  listeners = /* @__PURE__ */ new Set();
  cwdBySession = /* @__PURE__ */ new Map();
  running = /* @__PURE__ */ new Map();
  disposed = false;
  constructor(opts) {
    this.rootDir = resolveRootDir(opts.rootDir);
    this.baseEnv = opts.env ?? process.env;
    this.shells = opts.shellRegistry ?? createShellProfileRegistry({ baseEnv: this.baseEnv, ...opts.shellRegistryOptions ?? {} });
    this.languages = opts.languageRegistry ?? createLanguageRuntimeRegistry({ baseEnv: this.baseEnv, ...opts.languageRegistryOptions ?? {} });
    this.defaultTimeoutMs = opts.defaultTimeoutMs ?? TERMINAL_TIMEOUT_MS;
    this.maxOutputChars = opts.maxOutputChars ?? DEFAULT_TOOL_OUTPUT_MAX_CHARS;
    this.maxCaptureBytes = opts.maxCaptureBytes ?? TERMINAL_MAX_BYTES;
    this.spill = opts.spill;
    this.spawnImpl = opts.spawnImpl ?? import_node_child_process5.spawn;
  }
  get shellRegistry() {
    return this.shells;
  }
  get languageRegistry() {
    return this.languages;
  }
  onEvent(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  getSessionCwd(sessionId) {
    return this.cwdBySession.get(sessionId);
  }
  setSessionCwd(sessionId, cwd) {
    const resolved = resolveCwdWithin(this.rootDir, cwd);
    this.cwdBySession.set(sessionId, resolved);
    return resolved;
  }
  resetSession(sessionId) {
    this.cwdBySession.delete(sessionId);
  }
  activeCount() {
    let count = 0;
    for (const set of this.running.values())
      count += set.size;
    return count;
  }
  /** shell 命令执行（ops_bash 的引擎入口；引擎内再兜底一次危险命令闸）。 */
  async run(opts) {
    this.assertNotDisposed();
    const sessionId = this.requireSession(opts.sessionId);
    if (typeof opts.command !== "string" || opts.command.length === 0) {
      throw new ExecEngineError("blocked", "\u547D\u4EE4\u4E0D\u80FD\u4E3A\u7A7A");
    }
    const blocked = hardRuleCheck(opts.command);
    if (blocked.blocked) {
      throw new ExecEngineError("blocked", blocked.reason ?? "\u5371\u9669\u547D\u4EE4\u5DF2\u62E6\u622A");
    }
    if (classifyCommand(opts.command) === "block") {
      throw new ExecEngineError("blocked", "\u5371\u9669\u547D\u4EE4\u5DF2\u62E6\u622A\uFF08\u5206\u7C7B\u5668\uFF09");
    }
    const profile = await this.resolveProfile(opts.profile);
    const cwd = this.resolveCwdForRun(sessionId, opts.cwd);
    return this.execute({
      sessionId,
      mode: "shell",
      toolName: opts.toolName ?? "ops_bash",
      label: opts.command,
      command: profile.command,
      args: profile.execArgs(opts.command),
      verbatim: profile.verbatim,
      encoding: profile.encoding,
      initEnv: profile.initEnv,
      cwd,
      timeoutMs: opts.timeoutMs ?? this.defaultTimeoutMs,
      extraEnv: opts.env,
      signal: opts.signal,
      profile: profile.key
    });
  }
  /** 语言运行时执行（ops_run_code 的引擎入口）：临时文件 → 解释器 → 流式 → 清理。 */
  async runCode(opts) {
    this.assertNotDisposed();
    const sessionId = this.requireSession(opts.sessionId);
    const runtime = this.languages.get(opts.runtime);
    if (!runtime) {
      const available = this.languages.list().map((r) => r.key).join(", ");
      throw new ExecEngineError("runtime_unavailable", `\u672A\u6CE8\u518C\u7684\u8FD0\u884C\u65F6\uFF1A${opts.runtime}`, available ? `\u53EF\u7528\u8FD0\u884C\u65F6\uFF1A${available}` : "\u5F53\u524D\u65E0\u5DF2\u6CE8\u518C\u8FD0\u884C\u65F6");
    }
    const availability = await this.languages.detect(runtime.key);
    if (!availability.available) {
      throw new ExecEngineError("runtime_unavailable", `\u8FD0\u884C\u65F6 ${runtime.key} \u4E0D\u53EF\u7528\uFF1A${availability.reason ?? "\u672A\u63A2\u6D4B\u5230"}`, availability.suggestion);
    }
    if (typeof opts.code !== "string" || opts.code.trim().length === 0) {
      throw new ExecEngineError("invalid_code", "code \u4E0D\u80FD\u4E3A\u7A7A");
    }
    if (opts.code.length > MAX_CODE_CHARS) {
      throw new ExecEngineError("invalid_code", `code \u8FC7\u957F\uFF08${opts.code.length} \u5B57\u7B26\uFF0C\u4E0A\u9650 ${MAX_CODE_CHARS}\uFF09`);
    }
    const cwd = this.resolveCwdForRun(sessionId, opts.cwd);
    const dir = await import_promises2.default.mkdtemp(import_node_path4.default.join(import_node_os.default.tmpdir(), "loopsoar-runcode-"));
    const codeFile = import_node_path4.default.join(dir, `main${runtime.fileExtension}`);
    await import_promises2.default.writeFile(codeFile, opts.code, { encoding: "utf8", mode: 384 });
    try {
      const invocation = resolveRuntimeInvocation(runtime, runtime.execArgs(codeFile), this.baseEnv);
      const result = await this.execute({
        sessionId,
        mode: "code",
        toolName: "ops_run_code",
        label: `${runtime.key} ${import_node_path4.default.basename(codeFile)}`,
        command: invocation.command,
        args: invocation.args,
        encoding: runtime.encoding,
        initEnv: runtime.initEnv,
        cwd,
        timeoutMs: opts.timeoutMs ?? this.defaultTimeoutMs,
        extraEnv: opts.env,
        signal: opts.signal,
        runtime: runtime.key,
        codeFile,
        keepTemp: opts.keepTemp
      });
      return opts.keepTemp ? { ...result, codeFile } : result;
    } finally {
      if (!opts.keepTemp) {
        await import_promises2.default.rm(dir, { recursive: true, force: true }).catch(() => void 0);
      }
    }
  }
  dispose() {
    if (this.disposed)
      return;
    this.disposed = true;
    for (const set of this.running.values()) {
      for (const child of set)
        void killProcessTree(child);
    }
    this.running.clear();
    this.cwdBySession.clear();
    this.listeners.clear();
  }
  assertNotDisposed() {
    if (this.disposed)
      throw new ExecEngineError("disposed", "ExecEngine \u5DF2\u91CA\u653E");
  }
  requireSession(sessionId) {
    if (typeof sessionId !== "string" || sessionId.length === 0) {
      throw new ExecEngineError("invalid_session", "sessionId \u4E0D\u80FD\u4E3A\u7A7A");
    }
    return sessionId;
  }
  async resolveProfile(requested) {
    if (requested) {
      const profile2 = this.shells.get(requested);
      if (profile2.builtin === true) {
        throw new ExecEngineError("profile_unavailable", "\u5185\u7F6E shell \u53EA\u7528\u4E8E\u4EA4\u4E92\u5F0F\u7EC8\u7AEF\uFF0C\u4E0D\u80FD\u4F5C\u4E3A\u547D\u4EE4\u6267\u884C\u5668", "\u8BF7\u6539\u7528\u7CFB\u7EDF shell\uFF08bash/sh/powershell\uFF09");
      }
      const availability = await this.shells.detect(requested);
      if (!availability.available) {
        throw new ExecEngineError("profile_unavailable", `shell ${requested} \u4E0D\u53EF\u7528\uFF1A${availability.reason ?? "\u672A\u63A2\u6D4B\u5230"}`, availability.suggestion);
      }
      return profile2;
    }
    const profile = await this.shells.defaultProfile();
    if (!profile) {
      throw new ExecEngineError("profile_unavailable", "\u5F53\u524D\u73AF\u5883\u672A\u63A2\u6D4B\u5230\u53EF\u7528 shell", "\u8BF7\u5B89\u88C5 bash/sh\uFF0C\u6216\u68C0\u67E5 PATH");
    }
    return profile;
  }
  resolveCwdForRun(sessionId, requested) {
    try {
      const cwd = resolveCwdWithin(this.rootDir, requested, this.cwdBySession.get(sessionId));
      if (requested !== void 0)
        this.cwdBySession.set(sessionId, cwd);
      return cwd;
    } catch (err) {
      if (err instanceof CwdError)
        throw new ExecEngineError(err.code, err.message);
      throw err;
    }
  }
  normalizeTimeout(timeoutMs) {
    const value = timeoutMs ?? this.defaultTimeoutMs;
    if (!Number.isFinite(value) || value <= 0) {
      throw new ExecEngineError("invalid_timeout", `\u65E0\u6548\u8D85\u65F6\uFF1A${timeoutMs}`);
    }
    return Math.min(Math.max(1e3, Math.round(value)), MAX_TIMEOUT_MS);
  }
  emit(event) {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
      }
    }
  }
  track(sessionId, child) {
    let set = this.running.get(sessionId);
    if (!set) {
      set = /* @__PURE__ */ new Set();
      this.running.set(sessionId, set);
    }
    set.add(child);
    child.once("close", () => {
      const current = this.running.get(sessionId);
      current?.delete(child);
      if (current && current.size === 0)
        this.running.delete(sessionId);
    });
  }
  execute(spec) {
    const timeoutMs = this.normalizeTimeout(spec.timeoutMs);
    const env = buildExecEnv({ base: this.baseEnv, initEnv: spec.initEnv, extra: spec.extraEnv });
    const startedAt = Date.now();
    const cwd = spec.cwd;
    return new Promise((resolve, reject) => {
      let stdoutDecoder;
      let stderrDecoder;
      try {
        stdoutDecoder = createOutputDecoder(spec.encoding);
        stderrDecoder = createOutputDecoder(spec.encoding);
      } catch (err) {
        reject(new ExecEngineError("runtime_unavailable", err instanceof Error ? err.message : String(err)));
        return;
      }
      let child;
      try {
        child = this.spawnImpl(spec.command, spec.args, {
          cwd,
          env,
          stdio: ["ignore", "pipe", "pipe"],
          detached: true,
          windowsHide: true,
          windowsVerbatimArguments: spec.verbatim === true
        });
      } catch (err) {
        reject(new ExecEngineError("spawn_failed", `\u65E0\u6CD5\u542F\u52A8 ${spec.command}\uFF1A${err instanceof Error ? err.message : String(err)}`));
        return;
      }
      this.track(spec.sessionId, child);
      this.emit({
        type: "start",
        mode: spec.mode,
        sessionId: spec.sessionId,
        ...spec.profile ? { profile: spec.profile } : {},
        ...spec.runtime ? { runtime: spec.runtime } : {},
        cwd,
        startedAt
      });
      let stdoutText = "";
      let stderrText = "";
      let stdoutBytes = 0;
      let stderrBytes = 0;
      let truncatedByBytes = false;
      let timedOut = false;
      let aborted = spec.signal?.aborted === true;
      let settled = false;
      const merged = [];
      const append = (stream, text) => {
        if (!text)
          return;
        if (stream === "stdout")
          stdoutText += text;
        else
          stderrText += text;
        merged.push(text);
        this.emit({ type: stream, data: text });
      };
      const onData = (stream) => (chunk) => {
        if (settled)
          return;
        if (stream === "stdout")
          stdoutBytes += chunk.length;
        else
          stderrBytes += chunk.length;
        if ((stream === "stdout" ? stdoutBytes : stderrBytes) > this.maxCaptureBytes) {
          truncatedByBytes = true;
          return;
        }
        const decoder = stream === "stdout" ? stdoutDecoder : stderrDecoder;
        append(stream, decoder.decode(chunk));
      };
      child.stdout?.on("data", onData("stdout"));
      child.stderr?.on("data", onData("stderr"));
      let timer;
      let fallbackTimer;
      let abortListener;
      const clearTimers = () => {
        if (timer)
          clearTimeout(timer);
        if (fallbackTimer)
          clearTimeout(fallbackTimer);
        if (abortListener && spec.signal)
          spec.signal.removeEventListener("abort", abortListener);
      };
      const kill = () => {
        void killProcessTree(child);
        if (!fallbackTimer) {
          fallbackTimer = setTimeout(() => {
            if (settled)
              return;
            void finalize(child.exitCode, child.signalCode, true);
          }, 5e3);
          fallbackTimer.unref?.();
        }
      };
      const finalize = async (code, signal, forced = false) => {
        if (settled)
          return;
        settled = true;
        clearTimers();
        if (stdoutDecoder)
          append("stdout", stdoutDecoder.flush());
        if (stderrDecoder)
          append("stderr", stderrDecoder.flush());
        const durationMs = Date.now() - startedAt;
        const rawContent = merged.join("");
        let spillPath;
        if (rawContent.length > this.maxOutputChars && this.spill) {
          try {
            const spilled = await this.spill({
              sessionId: spec.sessionId,
              toolName: spec.toolName,
              text: rawContent,
              ...spec.mode === "shell" ? { command: spec.label } : {},
              ...spec.runtime ? { runtime: spec.runtime } : {}
            });
            spillPath = spilled?.path;
          } catch {
            spillPath = void 0;
          }
        }
        const clipped = clipToolOutput(rawContent, {
          maxChars: this.maxOutputChars,
          ...spillPath ? { spillPath } : {}
        });
        const result = {
          ok: code === 0 && !timedOut && !aborted && !forced,
          exitCode: code,
          signal,
          timedOut,
          aborted,
          stdout: limitLines(clipToolOutput(stdoutText, { maxChars: this.maxOutputChars }).text),
          stderr: limitLines(clipToolOutput(stderrText, { maxChars: this.maxOutputChars }).text),
          content: clipped.text,
          clipped: clipped.clipped,
          omittedChars: clipped.omittedChars,
          ...spillPath ? { spillPath } : {},
          cwd,
          durationMs,
          truncatedByBytes,
          ...spec.profile ? { profile: spec.profile } : {},
          ...spec.runtime ? { runtime: spec.runtime } : {}
        };
        this.emit({ type: "exit", code, signal, timedOut, durationMs });
        resolve(result);
      };
      child.once("error", (err) => {
        if (settled)
          return;
        settled = true;
        clearTimers();
        reject(new ExecEngineError("spawn_failed", `\u65E0\u6CD5\u6267\u884C ${spec.command}\uFF1A${err.code ? err.code + " " : ""}${err.message}`));
      });
      child.once("close", (code, signal) => {
        void finalize(code, signal);
      });
      timer = setTimeout(() => {
        if (settled)
          return;
        timedOut = true;
        kill();
      }, timeoutMs);
      timer.unref?.();
      if (spec.signal) {
        abortListener = () => {
          if (settled)
            return;
          aborted = true;
          kill();
        };
        if (spec.signal.aborted) {
          aborted = true;
          kill();
        } else {
          spec.signal.addEventListener("abort", abortListener, { once: true });
        }
      }
    });
  }
};

// packages/mobile-terminal/dist/execFormat.js
function execResultToToolResult(result) {
  const parts = [];
  if (result.content)
    parts.push(result.content);
  if (result.timedOut)
    parts.push(`[\u8D85\u65F6 ${result.durationMs}ms\uFF0C\u5DF2\u7EC8\u6B62]`);
  else if (result.exitCode !== null && result.exitCode !== 0)
    parts.push(`[\u9000\u51FA\u7801 ${result.exitCode}]`);
  if (result.aborted)
    parts.push("[\u6267\u884C\u5DF2\u53D6\u6D88]");
  if (result.truncatedByBytes)
    parts.push("[\u8F93\u51FA\u8D85\u8FC7\u6355\u83B7\u4E0A\u9650\uFF0C\u5DF2\u4E22\u5F03\u90E8\u5206]");
  const content = parts.join("\n").trimEnd() || "(\u65E0\u8F93\u51FA)";
  if (result.ok)
    return { ok: true, content };
  const error = result.timedOut ? "timeout" : result.aborted ? "aborted" : result.exitCode === null ? "signal" : `exit_code_${result.exitCode}`;
  return { ok: false, content, error };
}

// packages/mobile-terminal/dist/opsBash.js
var OPS_BASH_TOOL_NAME = "ops_bash";
var opsBashParameters = z.object({
  /** 与 harness bash 同名同义：命令意图说明（审计与防滥用锚点，必填）。 */
  description: z.string().min(1).max(2e3),
  command: z.string().min(1).max(8e3),
  workdir: z.string().min(1).max(1024).optional(),
  timeoutMs: z.number().int().min(1e3).max(12e4).optional(),
  /** 从已探测 profile 中显式选择 shell；缺省用会话默认 shell。 */
  shell: z.enum(PROFILE_KEYS).optional()
}).strict();
function createOpsBashTool(opts) {
  return {
    name: opts.name ?? OPS_BASH_TOOL_NAME,
    description: "\u5728\u672C\u673A shell \u4E2D\u6267\u884C\u4E00\u6761\u547D\u4EE4\uFF08\u624B\u673A/\u684C\u9762\u540C\u4E00\u5F15\u64CE\uFF09\u3002\u8FD4\u56DE\u5408\u5E76\u8F93\u51FA\uFF1B\u8D85\u8FC7 20k \u5B57\u7B26\u4F1A\u622A\u65AD\u5E76\u843D\u76D8\u3002",
    permissions: { terminal: true },
    schema: opsBashParameters,
    async execute(ctx) {
      const parsed = opsBashParameters.safeParse(ctx.params);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        return {
          ok: false,
          content: `\u53C2\u6570\u9519\u8BEF\uFF1A${issue?.path.join(".") ?? ""} ${issue?.message ?? "\u4E0D\u5408\u6CD5"}`,
          error: "invalid_params"
        };
      }
      try {
        const result = await opts.engine.run({
          sessionId: ctx.sessionId ?? ctx.agentId,
          command: parsed.data.command,
          ...parsed.data.workdir ? { cwd: parsed.data.workdir } : {},
          ...parsed.data.timeoutMs ? { timeoutMs: parsed.data.timeoutMs } : {},
          ...parsed.data.shell ? { profile: parsed.data.shell } : {},
          ...ctx.signal ? { signal: ctx.signal } : {},
          toolName: OPS_BASH_TOOL_NAME
        });
        return execResultToToolResult(result);
      } catch (err) {
        return toErrorResult(err);
      }
    }
  };
}
function toErrorResult(err) {
  if (err instanceof ExecEngineError) {
    const suggestion = err.suggestion ? `
\u5EFA\u8BAE\uFF1A${err.suggestion}` : "";
    return { ok: false, content: `[\u5DF2\u62D2\u7EDD] ${err.message}${suggestion}`, error: err.code };
  }
  return { ok: false, content: `[\u6267\u884C\u5931\u8D25] ${err instanceof Error ? err.message : String(err)}`, error: "internal_error" };
}

// packages/mobile-terminal/dist/opsRunCode.js
var OPS_RUN_CODE_TOOL_NAME = "ops_run_code";
var opsRunCodeParameters = z.object({
  runtime: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,31}$/),
  code: z.string().min(1).max(2e5),
  workdir: z.string().min(1).max(1024).optional(),
  timeoutMs: z.number().int().min(1e3).max(12e4).optional()
}).strict();
function createOpsRunCodeTool(opts) {
  return {
    name: opts.name ?? OPS_RUN_CODE_TOOL_NAME,
    description: "\u7528\u6307\u5B9A\u8BED\u8A00\u8FD0\u884C\u65F6\u6267\u884C\u4E00\u6BB5\u4EE3\u7801\uFF08node/python3 \u7B49\uFF0C\u6309\u5DF2\u63A2\u6D4B\u6CE8\u518C\u7684\u8FD0\u884C\u65F6\uFF09\u3002\u8F93\u51FA\u8D85\u8FC7 20k \u5B57\u7B26\u4F1A\u622A\u65AD\u5E76\u843D\u76D8\u3002",
    permissions: { terminal: true },
    schema: opsRunCodeParameters,
    async execute(ctx) {
      const parsed = opsRunCodeParameters.safeParse(ctx.params);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        return {
          ok: false,
          content: `\u53C2\u6570\u9519\u8BEF\uFF1A${issue?.path.join(".") ?? ""} ${issue?.message ?? "\u4E0D\u5408\u6CD5"}`,
          error: "invalid_params"
        };
      }
      try {
        const result = await opts.engine.runCode({
          sessionId: ctx.sessionId ?? ctx.agentId,
          runtime: parsed.data.runtime,
          code: parsed.data.code,
          ...parsed.data.workdir ? { cwd: parsed.data.workdir } : {},
          ...parsed.data.timeoutMs ? { timeoutMs: parsed.data.timeoutMs } : {},
          ...ctx.signal ? { signal: ctx.signal } : {}
        });
        return execResultToToolResult(result);
      } catch (err) {
        return toErrorResult(err);
      }
    }
  };
}

// packages/mobile-terminal/dist/persistentTerminal.js
var import_node_child_process6 = require("node:child_process");
var TerminalError = class extends Error {
  code;
  suggestion;
  constructor(code, message, suggestion) {
    super(message);
    this.code = code;
    this.suggestion = suggestion;
    this.name = "TerminalError";
  }
};
var FLUSH_THRESHOLD_BYTES = 64 * 1024;
var MAX_RETAINED_EXITED = 16;
var TerminalManager = class {
  rootDir;
  baseEnv;
  registry;
  maxSessions;
  idleMs;
  bufferBytes;
  maxInputBytes;
  flushIntervalMs;
  now;
  spawnImpl;
  terminals = /* @__PURE__ */ new Map();
  listeners = /* @__PURE__ */ new Set();
  idleTimer;
  seq = 0;
  disposed = false;
  constructor(opts) {
    this.rootDir = resolveRootDir(opts.rootDir);
    this.baseEnv = opts.env ?? process.env;
    this.registry = opts.registry ?? createShellProfileRegistry({ baseEnv: this.baseEnv, ...opts.shellRegistryOptions ?? {} });
    this.maxSessions = opts.maxSessions ?? TERMINAL_MAX_SESSIONS;
    this.idleMs = opts.idleMs ?? TERMINAL_IDLE_MS;
    this.bufferBytes = opts.bufferBytes ?? TERMINAL_BUFFER_BYTES;
    this.maxInputBytes = opts.maxInputBytes ?? TERMINAL_INPUT_MAX_BYTES;
    this.flushIntervalMs = opts.flushIntervalMs ?? 30;
    this.now = opts.now ?? Date.now;
    this.spawnImpl = opts.spawnImpl ?? import_node_child_process6.spawn;
    this.idleTimer = setInterval(() => this.sweepIdle(), Math.max(10, opts.checkIntervalMs ?? 5e3));
    this.idleTimer.unref?.();
  }
  get shellRegistry() {
    return this.registry;
  }
  onEvent(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  list() {
    return Array.from(this.terminals.values()).map((r) => ({ ...r.info })).sort((a, b) => a.startedAt - b.startedAt);
  }
  listBySession(sessionId) {
    return this.list().filter((t) => t.sessionId === sessionId);
  }
  /** 打开一条持久终端；等待子进程 spawn 成功（ready）或失败。 */
  async start(opts) {
    this.assertNotDisposed();
    if (typeof opts.sessionId !== "string" || opts.sessionId.length === 0) {
      throw new TerminalError("not_ready", "sessionId \u4E0D\u80FD\u4E3A\u7A7A");
    }
    if (this.activeCount() >= this.maxSessions) {
      throw new TerminalError("limit", `\u7EC8\u7AEF\u6570\u5DF2\u8FBE\u4E0A\u9650\uFF08${this.maxSessions}\uFF09`, "\u8BF7\u5148\u5173\u95ED\u4E0D\u7528\u7684\u7EC8\u7AEF");
    }
    const profile = await this.resolveProfile(opts.profile);
    let cwd;
    try {
      cwd = resolveCwdWithin(this.rootDir, opts.cwd);
    } catch (err) {
      if (err instanceof CwdError)
        throw new TerminalError("cwd_missing", err.message);
      throw err;
    }
    const terminalId = `term-${++this.seq}`;
    const startedAt = this.now();
    const info = {
      terminalId,
      sessionId: opts.sessionId,
      profile: profile.key,
      label: opts.label ?? profile.label,
      cwd,
      state: "starting",
      startedAt
    };
    const env = buildExecEnv({ base: this.baseEnv, initEnv: profile.initEnv });
    let child;
    try {
      child = this.spawnImpl(profile.command, profile.persistentArgs, {
        cwd,
        env,
        stdio: ["pipe", "pipe", "pipe"],
        detached: true,
        windowsHide: true,
        windowsVerbatimArguments: profile.verbatim === true
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new TerminalError("spawn_failed", `\u65E0\u6CD5\u542F\u52A8 ${profile.command}\uFF1A${message}`);
    }
    const record = {
      info,
      child,
      profile,
      stdoutDecoder: createOutputDecoder(profile.encoding),
      stderrDecoder: createOutputDecoder(profile.encoding),
      ring: [],
      ringBytes: 0,
      pending: "",
      pendingBytes: 0,
      lastActivity: startedAt,
      closing: false,
      exitEmitted: false
    };
    if (typeof child.pid === "number")
      info.pid = child.pid;
    this.terminals.set(terminalId, record);
    this.pruneExited();
    child.stdout?.on("data", (chunk) => this.onChildData(record, "stdout", chunk));
    child.stderr?.on("data", (chunk) => this.onChildData(record, "stderr", chunk));
    return new Promise((resolve, reject) => {
      let settled = false;
      child.once("spawn", () => {
        if (settled)
          return;
        settled = true;
        info.state = "ready";
        this.emit({ type: "state", terminal: { ...info } });
        if (profile.initInput)
          child.stdin?.write(profile.initInput);
        resolve({ ...info });
      });
      child.once("error", (err) => {
        if (settled) {
          this.emit({ type: "error", terminalId, code: "spawn_failed", message: err.message });
          return;
        }
        settled = true;
        info.state = "error";
        info.reason = err.message;
        this.emit({ type: "state", terminal: { ...info } });
        this.emit({ type: "error", terminalId, code: "spawn_failed", message: err.message });
        reject(new TerminalError("spawn_failed", `\u65E0\u6CD5\u542F\u52A8 ${profile.command}\uFF1A${err.code ?? ""} ${err.message}`));
      });
      child.once("close", (code, signal) => this.onChildClose(record, code, signal));
    });
  }
  /** 写 stdin：先按 shell 行尾归一，再逐行过危险命令闸（fail-closed）。 */
  input(terminalId, data) {
    const record = this.requireReady(terminalId);
    if (typeof data !== "string" || data.length === 0)
      return { accepted: true };
    const bytes = Buffer.byteLength(data, "utf8");
    if (bytes > this.maxInputBytes) {
      throw new TerminalError("input_too_large", `\u5355\u6B21\u8F93\u5165 ${bytes}B \u8D85\u8FC7\u4E0A\u9650 ${this.maxInputBytes}B`);
    }
    const normalized = this.normalizeInput(record.profile, data);
    const lines = normalized.split("\n").map((line) => line.replace(/\r$/, ""));
    for (const line of lines) {
      if (!line.trim())
        continue;
      const check = hardRuleCheck(line);
      if (check.blocked) {
        const reason = check.reason ?? "\u5371\u9669\u547D\u4EE4\u5DF2\u62E6\u622A";
        this.emit({ type: "data", terminalId, data: `
[\u5371\u9669\u547D\u4EE4\u5DF2\u62E6\u622A] ${reason}
` });
        record.child.stdin?.write(record.profile.lineEnding === "crlf" ? "\r\n" : "\n");
        return { accepted: false, blocked: true, reason };
      }
    }
    record.child.stdin?.write(normalized);
    record.lastActivity = this.now();
    return { accepted: true };
  }
  /** v1 无 PTY：只回 ack，不改变进程窗口尺寸。 */
  resize(terminalId, cols, rows) {
    this.require(terminalId);
    if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || rows < 1) {
      throw new TerminalError("not_ready", `\u65E0\u6548\u5C3A\u5BF8\uFF1A${cols}x${rows}`);
    }
    return { applied: false, cols, rows, reason: "v1 \u7BA1\u9053\u6A21\u5F0F\u4E0D\u652F\u6301 resize\uFF08\u65E0 PTY\uFF09" };
  }
  /** 发送 Ctrl+C：写 \x03，POSIX 家族同时给进程组 SIGINT。 */
  interrupt(terminalId) {
    const record = this.require(terminalId);
    record.lastActivity = this.now();
    try {
      record.child.stdin?.write("");
    } catch {
    }
    if (record.profile.kind !== "windows" && record.child.pid) {
      try {
        process.kill(-record.child.pid, "SIGINT");
      } catch {
      }
    }
    return true;
  }
  /** 关闭单终端：标记 exited、杀进程树；实际退出事件由 close 回调补齐。 */
  close(terminalId, reason = "closed") {
    const record = this.terminals.get(terminalId);
    if (!record || record.info.state === "exited" || record.info.state === "error")
      return;
    record.closing = true;
    record.info.state = "exited";
    record.info.reason = reason;
    this.flush(record);
    void killProcessTree(record.child);
    this.emit({ type: "state", terminal: { ...record.info } });
  }
  closeSession(sessionId) {
    let count = 0;
    for (const record of this.terminals.values()) {
      if (record.info.sessionId === sessionId && record.info.state !== "exited" && record.info.state !== "error") {
        this.close(record.info.terminalId, "session_closed");
        count += 1;
      }
    }
    return count;
  }
  closeAll(reason = "disposed") {
    let count = 0;
    for (const record of this.terminals.values()) {
      if (record.info.state !== "exited" && record.info.state !== "error") {
        this.close(record.info.terminalId, reason);
        count += 1;
      }
    }
    return count;
  }
  /** 重连回放：返回 ring buffer 内最近输出。 */
  history(terminalId) {
    const record = this.require(terminalId);
    return record.ring.join("");
  }
  activeCount() {
    let count = 0;
    for (const record of this.terminals.values()) {
      if (record.info.state === "ready" || record.info.state === "starting")
        count += 1;
    }
    return count;
  }
  dispose() {
    if (this.disposed)
      return;
    this.disposed = true;
    clearInterval(this.idleTimer);
    for (const record of this.terminals.values()) {
      if (record.flushTimer)
        clearTimeout(record.flushTimer);
      void killProcessTree(record.child);
    }
    this.terminals.clear();
    this.listeners.clear();
  }
  assertNotDisposed() {
    if (this.disposed)
      throw new TerminalError("disposed", "TerminalManager \u5DF2\u91CA\u653E");
  }
  async resolveProfile(key) {
    if (key) {
      const profile2 = this.registry.get(key);
      const availability = await this.registry.detect(key);
      if (!availability.available) {
        throw new TerminalError("profile_unavailable", `shell ${key} \u4E0D\u53EF\u7528\uFF1A${availability.reason ?? "\u672A\u63A2\u6D4B\u5230"}`, availability.suggestion);
      }
      return profile2;
    }
    const profile = await this.registry.defaultProfile();
    if (!profile) {
      throw new TerminalError("profile_unavailable", "\u5F53\u524D\u73AF\u5883\u672A\u63A2\u6D4B\u5230\u53EF\u7528 shell", "\u8BF7\u5B89\u88C5 bash/sh\uFF0C\u6216\u68C0\u67E5 PATH");
    }
    return profile;
  }
  normalizeInput(profile, data) {
    const lf = data.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    return profile.lineEnding === "crlf" ? lf.replace(/\n/g, "\r\n") : lf;
  }
  require(terminalId) {
    const record = this.terminals.get(terminalId);
    if (!record)
      throw new TerminalError("not_found", `\u7EC8\u7AEF\u4E0D\u5B58\u5728\uFF1A${terminalId}`);
    return record;
  }
  requireReady(terminalId) {
    const record = this.require(terminalId);
    if (record.info.state !== "ready") {
      throw new TerminalError("not_ready", `\u7EC8\u7AEF\u672A\u5C31\u7EEA\uFF08\u5F53\u524D ${record.info.state}\uFF09\uFF1A${terminalId}`);
    }
    return record;
  }
  onChildData(record, stream, chunk) {
    const decoder = stream === "stdout" ? record.stdoutDecoder : record.stderrDecoder;
    const text = decoder.decode(chunk);
    if (!text)
      return;
    this.appendRing(record, text);
    record.lastActivity = this.now();
    record.pending += text;
    record.pendingBytes += Buffer.byteLength(text, "utf8");
    if (record.pendingBytes >= FLUSH_THRESHOLD_BYTES) {
      this.flush(record);
    } else if (!record.flushTimer) {
      record.flushTimer = setTimeout(() => {
        record.flushTimer = void 0;
        this.flush(record);
      }, this.flushIntervalMs);
      record.flushTimer.unref?.();
    }
  }
  appendRing(record, text) {
    record.ring.push(text);
    record.ringBytes += Buffer.byteLength(text, "utf8");
    while (record.ringBytes > this.bufferBytes && record.ring.length > 1) {
      const removed = record.ring.shift();
      if (removed)
        record.ringBytes -= Buffer.byteLength(removed, "utf8");
    }
  }
  flush(record) {
    if (record.flushTimer) {
      clearTimeout(record.flushTimer);
      record.flushTimer = void 0;
    }
    if (!record.pending)
      return;
    const text = normalizeTerminalText(record.pending);
    record.pending = "";
    record.pendingBytes = 0;
    if (text)
      this.emit({ type: "data", terminalId: record.info.terminalId, data: text });
  }
  onChildClose(record, code, signal) {
    this.flush(record);
    const tail = record.stdoutDecoder.flush() + record.stderrDecoder.flush();
    if (tail) {
      this.appendRing(record, tail);
      record.pending += tail;
      record.pendingBytes += Buffer.byteLength(tail, "utf8");
      this.flush(record);
    }
    if (record.info.state !== "exited") {
      record.info.state = "exited";
      record.info.reason = record.closing ? `closed:${record.info.reason ?? "closed"}` : "process_exit";
    }
    if (!record.exitEmitted) {
      record.exitEmitted = true;
      this.emit({ type: "exit", terminalId: record.info.terminalId, code, signal });
    }
    this.emit({ type: "state", terminal: { ...record.info } });
  }
  sweepIdle() {
    if (this.disposed)
      return;
    const now = this.now();
    for (const record of this.terminals.values()) {
      if (record.info.state !== "ready")
        continue;
      if (now - record.lastActivity >= this.idleMs)
        this.close(record.info.terminalId, "idle");
    }
  }
  pruneExited() {
    const exited = Array.from(this.terminals.values()).filter((r) => r.info.state === "exited" || r.info.state === "error");
    if (exited.length <= MAX_RETAINED_EXITED)
      return;
    exited.sort((a, b) => a.info.startedAt - b.info.startedAt).slice(0, exited.length - MAX_RETAINED_EXITED).forEach((r) => this.terminals.delete(r.info.terminalId));
  }
  emit(event) {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
      }
    }
  }
};

// packages/mobile-terminal/dist/protocol.js
var profileEnum = z.enum(PROFILE_KEYS);
var requestIdSchema = z.string().min(1).max(200).optional();
var terminalIdSchema = z.string().min(1).max(100);
var sessionIdSchema = z.string().min(1).max(200);
var cwdSchema = z.string().min(1).max(1024);
var labelSchema = z.string().min(1).max(100);
var profilesSchema = z.object({ type: z.literal("terminal.profiles"), requestId: requestIdSchema }).strict();
var openSchema = z.object({
  type: z.literal("terminal.open"),
  requestId: requestIdSchema,
  profile: profileEnum.optional(),
  sessionId: sessionIdSchema.optional(),
  cwd: cwdSchema.optional(),
  label: labelSchema.optional()
}).strict();
var inputSchema = z.object({ type: z.literal("terminal.input"), terminalId: terminalIdSchema, data: z.string().max(65536) }).strict();
var resizeSchema = z.object({
  type: z.literal("terminal.resize"),
  terminalId: terminalIdSchema,
  cols: z.number().int().min(1).max(1e3),
  rows: z.number().int().min(1).max(1e3)
}).strict();
var closeSchema = z.object({ type: z.literal("terminal.close"), terminalId: terminalIdSchema }).strict();
var closeSessionSchema = z.object({ type: z.literal("terminal.close_session"), sessionId: sessionIdSchema }).strict();
var clientMessageSchema = z.discriminatedUnion("type", [
  profilesSchema,
  openSchema,
  inputSchema,
  resizeSchema,
  closeSchema,
  closeSessionSchema
]);
var TerminalProtocolError = class extends Error {
  code;
  constructor(code, message) {
    super(message);
    this.code = code;
    this.name = "TerminalProtocolError";
  }
};
var KNOWN_TYPES = /* @__PURE__ */ new Set([
  "terminal.profiles",
  "terminal.open",
  "terminal.input",
  "terminal.resize",
  "terminal.close",
  "terminal.close_session"
]);
function parseTerminalClientMessage(raw) {
  let decoded;
  try {
    const text = typeof raw === "string" ? raw : new TextDecoder("utf-8").decode(raw);
    decoded = JSON.parse(text);
  } catch (err) {
    throw new TerminalProtocolError("bad_json", `\u65E0\u6CD5\u89E3\u6790\u7EC8\u7AEF\u6D88\u606F JSON\uFF1A${err instanceof Error ? err.message : String(err)}`);
  }
  if (decoded && typeof decoded === "object" && "type" in decoded) {
    const type = decoded.type;
    if (typeof type === "string" && !KNOWN_TYPES.has(type)) {
      throw new TerminalProtocolError("unknown_type", `\u672A\u77E5\u7EC8\u7AEF\u6D88\u606F\u7C7B\u578B\uFF1A${type}`);
    }
  }
  const result = clientMessageSchema.safeParse(decoded);
  if (!result.success) {
    const issue = result.error.issues[0];
    const where = issue?.path.length ? `\uFF08\u5B57\u6BB5 ${issue.path.join(".")}\uFF09` : "";
    throw new TerminalProtocolError("invalid_payload", `\u7EC8\u7AEF\u6D88\u606F\u4E0D\u5408\u6CD5${where}\uFF1A${issue?.message ?? "\u672A\u77E5\u9519\u8BEF"}`);
  }
  return result.data;
}
function encodeTerminalServerMessage(message) {
  return JSON.stringify(message);
}

// packages/mobile-host/src/askBus.ts
var import_node_crypto = require("node:crypto");
var AskBus = class {
  constructor(opts = {}) {
    this.opts = opts;
    this.timeoutMs = opts.timeoutMs ?? 18e4;
  }
  pending = /* @__PURE__ */ new Map();
  timeoutMs;
  /** 发起询问并等待回答；超时返回 answered=false。 */
  ask(input) {
    const requestId = "ask-" + (0, import_node_crypto.randomUUID)();
    const request = {
      requestId,
      question: input.question,
      createdAt: Date.now(),
      ...input.header ? { header: input.header } : {},
      ...input.options && input.options.length > 0 ? { options: [...input.options] } : {},
      ...input.sessionId ? { sessionId: input.sessionId } : {}
    };
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        this.opts.onResolved?.(requestId);
        resolve({ answered: false });
      }, this.timeoutMs);
      timer.unref?.();
      this.pending.set(requestId, { request, resolve, timer });
      this.opts.onRequest?.(request);
    });
  }
  /** 重连时补发未决询问（同一 requestId，前端按 id 去重）。 */
  pendingRequests() {
    return [...this.pending.values()].map((item) => item.request);
  }
  respond(requestId, answer, skipped) {
    const entry = this.pending.get(requestId);
    if (!entry) return { ok: false, resolved: false, requestId };
    clearTimeout(entry.timer);
    this.pending.delete(requestId);
    this.opts.onResolved?.(requestId);
    const text = typeof answer === "string" ? answer.trim() : "";
    entry.resolve(skipped || text.length === 0 ? { answered: false } : { answered: true, answer: text });
    return { ok: true, resolved: true, requestId };
  }
  dispose() {
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.resolve({ answered: false });
      this.pending.delete(id);
    }
  }
};

// packages/mobile-host/src/browseProxy.ts
var import_node_http = __toESM(require("node:http"), 1);
var import_node_https = __toESM(require("node:https"), 1);
var import_node_zlib = __toESM(require("node:zlib"), 1);
var BROWSE_MAX_BYTES = 8 * 1024 * 1024;
var BROWSE_TIMEOUT_MS = 2e4;
var SANDBOX_CSP = "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox";
function looksHtml(contentType, head) {
  if (/text\/html|application\/xhtml\+xml/i.test(contentType)) return true;
  if (contentType.length > 0 && !/text\/|application\/xml|application\/json/i.test(contentType)) return false;
  return /^\s*(<!doctype html|<html|<head|<body|<!--)/i.test(head);
}
function pinnedLookup(ips) {
  return (_hostname, options, callback) => {
    const list = ips.map((ip) => ({ address: ip, family: ip.includes(":") ? 6 : 4 }));
    if (options && options.all) callback(null, list);
    else callback(null, list[0].address, list[0].family);
  };
}
function requestOnce(url, ips, timeoutMs, maxBytes) {
  return new Promise((resolve, reject) => {
    const isHttps = url.protocol === "https:";
    const mod = isHttps ? import_node_https.default : import_node_http.default;
    const hostname = url.hostname.replace(/^\[(.*)\]$/, "$1");
    let settled = false;
    const done2 = (fn) => {
      if (settled) return;
      settled = true;
      fn();
    };
    const req = mod.request(
      {
        protocol: url.protocol,
        hostname,
        port: url.port ? Number(url.port) : isHttps ? 443 : 80,
        path: url.pathname + url.search,
        method: "GET",
        // 钉扎：命中哪个 IP 由守卫决定，系统 DNS 不再参与
        lookup: pinnedLookup(ips),
        // SNI 与证书校验都用原主机名，钉扎不改变信任链
        servername: isHttps ? hostname : void 0,
        headers: {
          // 不转发任何入站头（尤其 Authorization）；只声明我们接受什么
          "user-agent": "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36 LoopsoarBot/1.0",
          accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8",
          "accept-language": "zh-CN,zh;q=0.9,en;q=0.8",
          // 允许压缩：移动网络下这是最大的省流量手段（也省我们的 8MB 预算）
          "accept-encoding": "gzip, deflate, br"
        }
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const headers = res.headers;
        if (status >= 300 && status < 400 && headers.location) {
          res.resume();
          done2(() => resolve({ status, headers, body: new Uint8Array(0), finalUrl: url.toString() }));
          return;
        }
        const encoding = String(headers["content-encoding"] ?? "").toLowerCase();
        const stream = encoding.includes("gzip") ? res.pipe(import_node_zlib.default.createGunzip()) : encoding.includes("br") ? res.pipe(import_node_zlib.default.createBrotliDecompress()) : encoding.includes("deflate") ? res.pipe(import_node_zlib.default.createInflate()) : res;
        const chunks = [];
        let total = 0;
        const finish = () => {
          done2(() => resolve({ status, headers, body: Buffer.concat(chunks), finalUrl: url.toString() }));
        };
        stream.on("data", (chunk) => {
          if (total >= maxBytes) return;
          const room = maxBytes - total;
          const slice = chunk.length > room ? chunk.subarray(0, room) : chunk;
          chunks.push(slice);
          total += slice.length;
        });
        stream.on("end", finish);
        stream.on("error", (err) => done2(() => reject(err)));
      }
    );
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error("\u6293\u53D6\u8D85\u65F6\uFF08" + timeoutMs + "ms\uFF09"));
    });
    req.on("error", (err) => done2(() => reject(err)));
    req.end();
  });
}
async function fetchGuarded(rawUrl, opts) {
  const timeoutMs = opts.timeoutMs ?? BROWSE_TIMEOUT_MS;
  const maxBytes = opts.maxBytes ?? BROWSE_MAX_BYTES;
  let current = rawUrl;
  let hops = 0;
  for (; ; ) {
    const { url, ips } = await assertPublicUrlWithDns(current, opts.resolveIps, { allowLoopback: true });
    if (ips.length === 0) throw new Error("\u76EE\u6807\u4E3B\u673A\u6CA1\u6709\u53EF\u7528 IP");
    const response = await requestOnce(url, ips, timeoutMs, maxBytes);
    if (response.status >= 300 && response.status < 400 && response.headers.location) {
      hops += 1;
      if (hops > MAX_REDIRECTS) throw new SsrfBlockedError("\u91CD\u5B9A\u5411\u8D85\u8FC7\u6700\u5927\u6B21\u6570 " + MAX_REDIRECTS);
      current = new URL(String(response.headers.location), url).toString();
      continue;
    }
    return response;
  }
}
function decodeText2(bytes, contentType) {
  const match = /charset\s*=\s*"?([\w-]+)/i.exec(contentType);
  const label = match ? match[1].toLowerCase() : "utf-8";
  try {
    return new TextDecoder(label).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}
function rewriteHtml(html, finalUrl) {
  let origin = finalUrl;
  try {
    origin = new URL(finalUrl).origin + "/";
  } catch {
  }
  let out = html;
  out = out.replace(/<base\b[^>]*>/gi, "");
  out = out.replace(/\s+integrity\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  out = out.replace(/\s+target\s*=\s*(?:"[^"]*"|'[^']*')/gi, "");
  const injection = '<base href="' + origin.replace(/"/g, "%22") + '"><script>(function(){try{function p(){try{parent.postMessage({__loopsoarBrowse:1,href:location.href,title:document.title},"*")}catch(e){}}window.addEventListener("load",p);document.addEventListener("click",function(){setTimeout(p,80)},true);}catch(e){}})();</script>';
  if (/<head\b[^>]*>/i.test(out)) {
    out = out.replace(/(<head\b[^>]*>)/i, "$1" + injection);
  } else if (/<html\b[^>]*>/i.test(out)) {
    out = out.replace(/(<html\b[^>]*>)/i, "$1" + injection);
  } else {
    out = injection + out;
  }
  return out;
}
async function browseFetch(rawUrl, opts) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return {
      ok: false,
      status: 502,
      finalUrl: rawUrl,
      contentType: "",
      error: "\u5730\u5740\u4E0D\u5408\u6CD5\uFF1A" + rawUrl.slice(0, 200)
    };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, status: 502, finalUrl: rawUrl, contentType: "", error: "\u53EA\u652F\u6301 http / https" };
  }
  try {
    const got = await fetchGuarded(parsed.toString(), opts);
    const contentType = String(got.headers["content-type"] ?? "");
    const head = decodeText2(got.body.subarray(0, 2048), contentType);
    if (looksHtml(contentType, head)) {
      return {
        ok: true,
        status: got.status,
        finalUrl: got.finalUrl,
        contentType: "text/html; charset=utf-8",
        html: rewriteHtml(decodeText2(got.body, contentType), got.finalUrl)
      };
    }
    return {
      ok: true,
      status: got.status,
      finalUrl: got.finalUrl,
      contentType: contentType || "application/octet-stream",
      bytes: got.body
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const isSsrf = err instanceof SsrfBlockedError || message.startsWith(SSRF_ERROR_PREFIX);
    return {
      ok: false,
      status: 502,
      finalUrl: rawUrl,
      contentType: "",
      error: (isSsrf ? "" : "\u6293\u53D6\u5931\u8D25\uFF1A") + message
    };
  }
}
function extractHtmlTitle(html) {
  const match = /<title[^>]*>([\s\S]{0,300}?)<\/title>/i.exec(html);
  if (!match) return "";
  return decodeEntities(match[1]).replace(/\s+/g, " ").trim();
}
var INLINE_SKIP = /<(script|style|noscript|svg|template)[\s\S]*?<\/\1>/gi;
function extractHtmlText(html, limit = 6e3) {
  const body = /<body[^>]*>([\s\S]*)<\/body>/i.exec(html)?.[1] ?? html;
  const stripped = body.replace(INLINE_SKIP, " ").replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li|h[1-6]|tr)>/gi, "\n").replace(/<[^>]+>/g, " ");
  return decodeEntities(stripped).split("\n").map((line) => line.replace(/[ \t\u00a0]+/g, " ").trim()).filter((line) => line.length > 0).join("\n").slice(0, limit);
}
function decodeEntities(text) {
  return text.replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&#x27;/gi, "'").replace(/&amp;/g, "&");
}
function searchUrlFor(engine, query) {
  if (engine === "duckduckgo") {
    return `https://duckduckgo.com/?q=${encodeURIComponent(query.trim())}`;
  }
  return buildSearchUrl(query, engine);
}
function browseHeaders(contentType, length) {
  return {
    "content-type": contentType,
    "content-length": String(length),
    // 明确不设 X-Frame-Options（对面设了也不转发，我们只回内容）
    "content-security-policy": SANDBOX_CSP,
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    // 每次都要新鲜：缓存一个被改写过的 HTML 只会让「刷新」看起来没生效
    "cache-control": "no-store"
  };
}

// packages/mobile-host/src/browseRoutes.ts
async function handleBrowseRoutes(deps, res) {
  const {
    pathname,
    method,
    url,
    platform,
    getSearchEngine,
    browseFetch: browseFetch2,
    searchUrlFor: searchUrlFor2,
    browseHeaders: browseHeaders2,
    extractHtmlTitle: extractHtmlTitle2,
    extractHtmlText: extractHtmlText2,
    sendJson: sendJson2
  } = deps;
  if (pathname === "/api/browse/search") {
    if (method !== "GET") {
      sendJson2(res, 405, { error: "\u65B9\u6CD5\u4E0D\u5141\u8BB8" });
      return true;
    }
    const query = (url.searchParams.get("q") ?? "").trim();
    if (!query) {
      sendJson2(res, 400, { error: "\u7F3A\u5C11\u641C\u7D22\u8BCD" });
      return true;
    }
    const target2 = searchUrlFor2(getSearchEngine(), query);
    if (url.searchParams.get("json") === "1") {
      sendJson2(res, 200, { url: target2 });
      return true;
    }
    res.writeHead(302, { location: target2, "cache-control": "no-store" });
    res.end();
    return true;
  }
  if (pathname !== "/api/browse" && pathname !== "/api/browse/text") return false;
  if (method !== "GET") {
    sendJson2(res, 405, { error: "\u65B9\u6CD5\u4E0D\u5141\u8BB8" });
    return true;
  }
  const target = (url.searchParams.get("url") ?? "").trim();
  if (!target) {
    sendJson2(res, 400, { error: "\u7F3A\u5C11 url \u53C2\u6570" });
    return true;
  }
  const result = await browseFetch2(target, {
    resolveIps: (host) => platform.net.resolveIps(host),
    getSearchEngine
  });
  if (pathname === "/api/browse/text") {
    if (!result.ok || result.html === void 0) {
      sendJson2(res, result.status, { error: result.error ?? "\u6293\u53D6\u5931\u8D25", url: result.finalUrl });
      return true;
    }
    sendJson2(res, 200, {
      url: result.finalUrl,
      title: extractHtmlTitle2(result.html) || result.finalUrl,
      text: extractHtmlText2(result.html)
    });
    return true;
  }
  if (!result.ok) {
    sendJson2(res, result.status, { error: result.error ?? "\u6293\u53D6\u5931\u8D25", url: result.finalUrl });
    return true;
  }
  const body = result.bytes ? Buffer.from(result.bytes) : Buffer.from(result.html ?? "", "utf8");
  res.writeHead(200, browseHeaders2(result.contentType, body.length));
  res.end(body);
  return true;
}

// packages/mobile-host/src/settings.ts
var import_node_fs3 = __toESM(require("node:fs"), 1);
var import_node_path5 = __toESM(require("node:path"), 1);
var import_node_crypto2 = require("node:crypto");

// packages/mobile-host/src/headerTemplates.ts
var HEADER_TEMPLATE_VARIABLES = ["sessionId", "provider", "model", "requestId", "timestamp"];
var PLACEHOLDER = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g;
function providerDefaultHeaders(provider, baseUrl) {
  const defaults = {};
  if (/(^|\/\/)opencode\.ai\/inference\//i.test(baseUrl) || /^opencode-?(go|zen)$/i.test(provider.trim())) {
    defaults["User-Agent"] = "Loopsoar/1.0";
    defaults["x-opencode-session"] = "{{sessionId}}";
  }
  return defaults;
}
function renderHeaderValue(value, vars) {
  return value.replace(PLACEHOLDER, (match, rawName) => {
    const name = rawName;
    if (!HEADER_TEMPLATE_VARIABLES.includes(name)) return match;
    return vars[name] ?? "";
  });
}
function renderHeaderTemplates(headers, vars) {
  if (!headers) return {};
  const output = {};
  for (const [key, value] of Object.entries(headers)) {
    output[key] = renderHeaderValue(value, vars);
  }
  return output;
}

// packages/mobile-host/src/settings.ts
function newProviderId() {
  return "p" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}
function normalizeProviders(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const row = item;
    const baseUrl = typeof row.baseUrl === "string" ? row.baseUrl.trim() : "";
    const name = typeof row.name === "string" && row.name.trim() ? row.name.trim() : "";
    if (!baseUrl || !name) continue;
    const models = [];
    if (Array.isArray(row.models)) {
      for (const m of row.models) {
        const rec = typeof m === "string" ? { id: m } : m;
        const id = rec && typeof rec.id === "string" ? rec.id.trim() : "";
        if (!id) continue;
        models.push({
          id,
          ...typeof rec?.contextWindow === "number" ? { contextWindow: rec.contextWindow } : {},
          ...typeof rec?.maxOutputTokens === "number" ? { maxOutputTokens: rec.maxOutputTokens } : {},
          ...typeof rec?.vision === "boolean" ? { vision: rec.vision } : {},
          ...typeof rec?.thinking === "boolean" ? { thinking: rec.thinking } : {},
          ...Array.isArray(rec?.thinkingEfforts) ? { thinkingEfforts: rec.thinkingEfforts.filter((x) => typeof x === "string") } : {}
        });
      }
    }
    out.push({
      id: typeof row.id === "string" && row.id ? row.id : newProviderId(),
      name,
      baseUrl,
      apiFormat: normalizeFormat(row.apiFormat),
      apiKey: typeof row.apiKey === "string" ? row.apiKey : "",
      models
    });
  }
  return out;
}
var DEFAULT_HEADERS = [
  "User-Agent: Loopsoar-Mobile/0.0.2",
  "Accept: application/json",
  "X-Title: Loopsoar"
].join("\n");
function parseHeaders(raw) {
  const out = {};
  for (const line of (raw ?? "").split("\n")) {
    const text = line.trim();
    if (!text || text.startsWith("#")) continue;
    const at = text.indexOf(":");
    if (at <= 0) continue;
    const name = text.slice(0, at).trim();
    const value = text.slice(at + 1).trim();
    if (name) out[name] = value;
  }
  return out;
}
var DEFAULTS = {
  version: 1,
  llm: { mode: "demo", baseUrl: "", model: "", apiFormat: "auto", headers: DEFAULT_HEADERS, modelProfiles: {} },
  apiKey: "",
  permissions: { ...DEFAULT_PERMISSIONS },
  contextWindow: null,
  maxOutputTokens: null,
  compressRatio: null,
  searchEngine: "bing",
  soulEnabled: true
};
function cloneDefaults() {
  return {
    ...DEFAULTS,
    llm: { ...DEFAULTS.llm },
    permissions: { ...DEFAULTS.permissions, workspaceRoots: [] }
  };
}
function normalizeMode(raw) {
  return raw === "openai" || raw === "anthropic" || raw === "demo" ? raw : "demo";
}
function normalizeFormat(raw) {
  return raw === "openai" || raw === "anthropic" ? raw : "auto";
}
function normalizeEngine(raw) {
  return raw === "duckduckgo" ? "duckduckgo" : "bing";
}
function normalizePositive(raw, min, max) {
  if (raw === null || raw === void 0) return null;
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.min(max, Math.max(min, Math.floor(n)));
}
function normalizeRatio(raw) {
  if (raw === null || raw === void 0) return null;
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n)) return null;
  return Math.min(0.95, Math.max(0.3, Math.round(n * 100) / 100));
}
var SettingsStore = class {
  constructor(dataDir, seed = {}) {
    this.dataDir = dataDir;
    this.file = import_node_path5.default.join(dataDir, "settings.json");
    this.cache = this.load(seed);
  }
  file;
  cache;
  cacheKey = "";
  listeners = /* @__PURE__ */ new Set();
  seedFromEnv(seed) {
    const base = cloneDefaults();
    const baseUrl = (seed.baseUrl ?? process.env.LOOPSOAR_LIVE_BASE_URL ?? "").trim();
    const model = (seed.model ?? process.env.LOOPSOAR_LIVE_MODEL ?? "").trim();
    const apiKey = (seed.apiKey ?? process.env.LOOPSOAR_LIVE_API_KEY ?? "").trim();
    const format = seed.format ?? "auto";
    if (baseUrl || model) {
      base.llm = {
        mode: baseUrl.includes("127.0.0.1") || baseUrl.includes("localhost") ? "demo" : "openai",
        baseUrl,
        model,
        apiFormat: format
      };
      base.apiKey = apiKey;
    }
    return base;
  }
  load(seed) {
    try {
      const stat2 = import_node_fs3.default.statSync(this.file);
      const raw = import_node_fs3.default.readFileSync(this.file, "utf8");
      this.cacheKey = stat2.size + ":" + stat2.mtimeMs;
      const parsed = JSON.parse(raw);
      return this.validate(parsed, this.seedFromEnv(seed));
    } catch {
      const seeded = this.seedFromEnv(seed);
      this.cacheKey = "";
      return seeded;
    }
  }
  validate(parsed, fallback) {
    const merged = {
      version: 1,
      llm: {
        mode: normalizeMode(parsed.llm?.mode ?? fallback.llm.mode),
        baseUrl: String(parsed.llm?.baseUrl ?? fallback.llm.baseUrl ?? "").trim(),
        model: String(parsed.llm?.model ?? fallback.llm.model ?? "").trim(),
        apiFormat: normalizeFormat(parsed.llm?.apiFormat ?? fallback.llm.apiFormat),
        headers: typeof parsed.llm?.headers === "string" ? parsed.llm.headers : fallback.llm.headers,
        modelProfiles: parsed.llm?.modelProfiles && typeof parsed.llm.modelProfiles === "object" ? parsed.llm.modelProfiles : fallback.llm.modelProfiles,
        providers: normalizeProviders(parsed.llm?.providers),
        ...typeof parsed.llm?.activeProviderId === "string" ? { activeProviderId: parsed.llm.activeProviderId } : {}
      },
      apiKey: typeof parsed.apiKey === "string" ? parsed.apiKey : fallback.apiKey,
      permissions: fallback.permissions,
      contextWindow: normalizePositive(parsed.contextWindow ?? fallback.contextWindow, 1024, 4e6),
      maxOutputTokens: normalizePositive(parsed.maxOutputTokens ?? fallback.maxOutputTokens, 64, 2e5),
      compressRatio: normalizeRatio(parsed.compressRatio ?? fallback.compressRatio),
      searchEngine: normalizeEngine(parsed.searchEngine ?? fallback.searchEngine),
      soulEnabled: typeof parsed.soulEnabled === "boolean" ? parsed.soulEnabled : fallback.soulEnabled
    };
    try {
      merged.permissions = parsed.permissions ? mergePermissions(parsed.permissions) : fallback.permissions;
    } catch {
      merged.permissions = fallback.permissions;
    }
    return merged;
  }
  /** 当前设置（带 mtime 缓存；外部改文件也能被感知）。 */
  read() {
    try {
      const stat2 = import_node_fs3.default.statSync(this.file);
      const key = stat2.size + ":" + stat2.mtimeMs;
      if (key !== this.cacheKey) {
        this.cacheKey = key;
        this.cache = this.validate(
          JSON.parse(import_node_fs3.default.readFileSync(this.file, "utf8")),
          cloneDefaults()
        );
      }
    } catch {
    }
    return this.cache;
  }
  onChange(listener) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  persist(next) {
    import_node_fs3.default.mkdirSync(this.dataDir, { recursive: true });
    const tmp = this.file + ".tmp";
    import_node_fs3.default.writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n", { mode: 384 });
    import_node_fs3.default.renameSync(tmp, this.file);
    try {
      import_node_fs3.default.chmodSync(this.file, 384);
    } catch {
    }
    this.cache = next;
    try {
      const stat2 = import_node_fs3.default.statSync(this.file);
      this.cacheKey = stat2.size + ":" + stat2.mtimeMs;
    } catch {
      this.cacheKey = "";
    }
  }
  /** 局部更新；返回落盘后的完整设置。 */
  patch(patch) {
    const current = this.read();
    const next = {
      ...current,
      llm: { ...current.llm },
      permissions: { ...current.permissions }
    };
    if (patch.llm) {
      if (patch.llm.mode !== void 0) next.llm.mode = normalizeMode(patch.llm.mode);
      if (patch.llm.baseUrl !== void 0) next.llm.baseUrl = String(patch.llm.baseUrl).trim();
      if (patch.llm.model !== void 0) next.llm.model = String(patch.llm.model).trim();
      if (patch.llm.apiFormat !== void 0) next.llm.apiFormat = normalizeFormat(patch.llm.apiFormat);
      if (patch.llm.headers !== void 0) next.llm.headers = String(patch.llm.headers);
      if (patch.llm.modelProfiles !== void 0) next.llm.modelProfiles = patch.llm.modelProfiles;
      if (patch.llm.providers !== void 0) {
        const previous = new Map((current.llm.providers ?? []).map((p) => [p.id, p.apiKey]));
        next.llm.providers = normalizeProviders(patch.llm.providers).map(
          (provider) => provider.apiKey.length > 0 ? provider : { ...provider, apiKey: previous.get(provider.id) ?? "" }
        );
      }
      if ("activeProviderId" in patch.llm) {
        if (typeof patch.llm.activeProviderId === "string") next.llm.activeProviderId = patch.llm.activeProviderId;
        else delete next.llm.activeProviderId;
      }
    }
    if (patch.clearApiKey === true) next.apiKey = "";
    else if (typeof patch.apiKey === "string" && patch.apiKey.length > 0) next.apiKey = patch.apiKey.trim();
    if (patch.permissions) {
      next.permissions = mergePermissions({ ...next.permissions, ...patch.permissions });
    }
    if (patch.contextWindow !== void 0) next.contextWindow = normalizePositive(patch.contextWindow, 1024, 4e6);
    if (patch.maxOutputTokens !== void 0) next.maxOutputTokens = normalizePositive(patch.maxOutputTokens, 64, 2e5);
    if (patch.compressRatio !== void 0) next.compressRatio = normalizeRatio(patch.compressRatio);
    if (patch.searchEngine !== void 0) next.searchEngine = normalizeEngine(patch.searchEngine);
    if (patch.soulEnabled !== void 0) next.soulEnabled = patch.soulEnabled === true;
    this.persist(next);
    for (const listener of this.listeners) {
      try {
        listener(next);
      } catch {
      }
    }
    return next;
  }
  /** 对外公开视图（绝不含密钥明文）。 */
  toPublic(workspaceRoot) {
    const current = this.read();
    const providers = (current.llm.providers ?? []).map((p) => ({
      id: p.id,
      name: p.name,
      baseUrl: p.baseUrl,
      apiFormat: p.apiFormat,
      hasKey: p.apiKey.length > 0,
      models: p.models
    }));
    return {
      llm: {
        ...current.llm,
        // Key 永不回传：ProviderConfig.apiKey 换成 hasKey 布尔。
        providers
      },
      secretSet: current.apiKey.length > 0,
      workspaceRoot,
      permissions: {
        read: current.permissions.read,
        write: current.permissions.write,
        terminal: current.permissions.terminal,
        network: current.permissions.network,
        confirmDangerousAlways: current.permissions.confirmDangerousAlways
      },
      contextWindow: current.contextWindow,
      maxOutputTokens: current.maxOutputTokens,
      compressRatio: current.compressRatio,
      searchEngine: current.searchEngine,
      soulEnabled: current.soulEnabled
    };
  }
  /** 真实端点是否已配齐（demo 模式由启动参数指向内置假上游，同样走这里）。 */
  isConfigured() {
    const current = this.read();
    const provider = (current.llm.providers ?? []).find((p) => p.id === current.llm.activeProviderId);
    if (provider) return provider.models.some((m) => m.id === current.llm.model);
    return current.llm.baseUrl.length > 0 && current.llm.model.length > 0;
  }
  /** 按设置构建 LLM 客户端；未配置返回 undefined（由 ChatService 回可读错误）。 */
  /**
   * 实际发出去的请求头（三处共用：对话、测试连接、拉模型列表）。
   *
   * 合并顺序：内置默认头 → 该供应商的已知必需头 → 用户自定义头。
   * 后写覆盖前写，所以用户永远能压掉任何一条。
   * 最后统一过一遍模板渲染：`{{sessionId}}` 这类占位替换成运行时值。
   *
   * 为什么要"供应商必需头"这一层：OpenCode Go 缺 `x-opencode-session` 直接 400，
   * 而用户不可能凭空知道要填这个模板——PC 端早就把它做成默认值了，这里对齐。
   */
  headersFor(providerName, baseUrl, sessionId) {
    const current = this.read();
    const merged = {
      ...parseHeaders(DEFAULT_HEADERS),
      ...providerDefaultHeaders(providerName, baseUrl),
      ...parseHeaders(current.llm.headers)
    };
    return renderHeaderTemplates(merged, {
      ...sessionId ? { sessionId } : {},
      provider: providerName,
      model: current.llm.model,
      requestId: (0, import_node_crypto2.randomUUID)(),
      timestamp: (/* @__PURE__ */ new Date()).toISOString()
    });
  }
  /**
   * 构建对话客户端。
   *
   * `sessionId` 用来渲染 `{{sessionId}}` 这类模板头——同一台设备上两个会话
   * 不能共用同一个 session 头，否则上游会把它们当成同一个连接而互相顶掉。
   */
  buildClient(sessionId) {
    const current = this.read();
    const provider = (current.llm.providers ?? []).find((p) => p.id === current.llm.activeProviderId);
    if (provider) {
      const headers2 = this.headersFor(provider.name, provider.baseUrl, sessionId);
      const format2 = provider.apiFormat === "auto" ? inferApiFormat(provider.baseUrl) : provider.apiFormat;
      const root = provider.baseUrl.replace(/\/+$/, "");
      const key = provider.apiKey || current.apiKey;
      if (format2 === "anthropic") {
        const baseUrl = /\/v1$/.test(root) ? root : root + "/v1";
        return createAnthropicClient({
          baseUrl,
          apiKey: key,
          model: current.llm.model,
          maxRetries: 0,
          headers: headers2
        });
      }
      return createOpenAiClient({
        baseUrl: root,
        ...key ? { apiKey: key } : {},
        model: current.llm.model,
        maxRetries: 0,
        headers: headers2
      });
    }
    if (!current.llm.baseUrl || !current.llm.model) return void 0;
    const format = current.llm.apiFormat === "auto" ? inferApiFormat(current.llm.baseUrl) : current.llm.apiFormat;
    const headers = this.headersFor("", current.llm.baseUrl, sessionId);
    if (format === "anthropic") {
      const root = current.llm.baseUrl.replace(/\/+$/, "");
      const baseUrl = /\/v1$/.test(root) ? root : root + "/v1";
      return createAnthropicClient({
        baseUrl,
        apiKey: current.apiKey,
        model: current.llm.model,
        maxRetries: 0,
        headers
      });
    }
    return createOpenAiClient({
      baseUrl: current.llm.baseUrl.replace(/\/+$/, ""),
      ...current.apiKey ? { apiKey: current.apiKey } : {},
      model: current.llm.model,
      maxRetries: 0,
      headers
    });
  }
  /** 供 health 摘要：只给 mode/model/baseUrl。 */
  summary() {
    const current = this.read();
    return {
      mode: current.llm.mode,
      ...current.llm.model ? { model: current.llm.model } : {},
      ...current.llm.baseUrl ? { baseUrl: current.llm.baseUrl } : {}
    };
  }
};
async function fetchModelsFrom(input, timeoutMs = 15e3) {
  const baseUrl = (input.baseUrl ?? "").trim().replace(/\/+$/, "");
  if (!baseUrl) return { supported: false, models: [], reason: "\u8FD8\u6CA1\u6709\u586B Base URL" };
  const format = !input.apiFormat || input.apiFormat === "auto" ? inferApiFormat(baseUrl) : input.apiFormat;
  if (format === "anthropic") {
    return {
      supported: false,
      models: [],
      reason: "Anthropic \u6CA1\u6709\u6A21\u578B\u5217\u8868\u7AEF\u70B9\uFF1B\u8BF7\u76F4\u63A5\u7528\u300C\u624B\u52A8\u8F93\u5165\u6A21\u578B\u540D\u300D\u6DFB\u52A0"
    };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers = renderHeaderTemplates(
      {
        ...parseHeaders(DEFAULT_HEADERS),
        ...providerDefaultHeaders("", baseUrl),
        ...parseHeaders(input.headers)
      },
      { requestId: (0, import_node_crypto2.randomUUID)(), timestamp: (/* @__PURE__ */ new Date()).toISOString(), model: "" }
    );
    if (input.apiKey) headers.authorization = "Bearer " + input.apiKey;
    const resp = await fetch(baseUrl + "/models", { method: "GET", headers, signal: controller.signal });
    const text = await resp.text();
    if (!resp.ok) {
      return { supported: false, models: [], reason: `HTTP ${resp.status}\uFF1A${text.slice(0, 200)}` };
    }
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      return { supported: false, models: [], reason: "\u4E0A\u6E38\u8FD4\u56DE\u7684\u4E0D\u662F JSON" };
    }
    const rows = Array.isArray(parsed?.data) ? parsed.data : Array.isArray(parsed) ? parsed : [];
    const models = [];
    for (const row of rows) {
      if (typeof row === "string") {
        models.push({ id: row });
        continue;
      }
      const record = row;
      const id = typeof record?.id === "string" ? record.id : typeof record?.name === "string" ? record.name : "";
      if (!id) continue;
      const ownedBy = typeof record?.owned_by === "string" ? record.owned_by : void 0;
      models.push({ id, ...ownedBy ? { ownedBy } : {}, raw: record });
    }
    models.sort((a, b) => a.id.localeCompare(b.id));
    return { supported: true, models };
  } catch (err) {
    const message = err instanceof Error ? err.name === "AbortError" ? "\u8BF7\u6C42\u8D85\u65F6" : err.message : String(err);
    return { supported: false, models: [], reason: message };
  } finally {
    clearTimeout(timer);
  }
}
function previewHeaders(input) {
  const merged = /* @__PURE__ */ new Map();
  const put = (rows, source) => {
    for (const [name, value] of Object.entries(rows)) {
      merged.set(name.toLowerCase(), { value, source });
    }
  };
  put(parseHeaders(DEFAULT_HEADERS), "default");
  put(providerDefaultHeaders(input.providerName ?? "", input.baseUrl), "provider");
  put(parseHeaders(input.headers), "custom");
  return [...merged.entries()].map(([name, row]) => ({ name, value: row.value, source: row.source })).sort((a, b) => a.name.localeCompare(b.name));
}
async function testConnection(req, store, timeoutMs = 2e4) {
  const current = store.read();
  const baseUrl = (req.baseUrl ?? current.llm.baseUrl ?? "").trim().replace(/\/+$/, "");
  const model = (req.model ?? current.llm.model ?? "").trim();
  const apiKey = typeof req.apiKey === "string" && req.apiKey.length > 0 ? req.apiKey.trim() : current.apiKey;
  const format = (req.apiFormat ?? current.llm.apiFormat ?? "auto") === "auto" ? inferApiFormat(baseUrl) : req.apiFormat ?? current.llm.apiFormat;
  if (!baseUrl || !model) return { ok: false, error: "\u8BF7\u5148\u586B\u5199\u63A5\u53E3\u5730\u5740\u4E0E\u6A21\u578B\u540D" };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = Date.now();
  try {
    const isAnthropic = format === "anthropic";
    const root = isAnthropic ? /(^|\/)v1$/.test(baseUrl) ? baseUrl : baseUrl + "/v1" : baseUrl;
    const url = isAnthropic ? root + "/messages" : root + "/chat/completions";
    const headers = {
      "content-type": "application/json",
      ...renderHeaderTemplates(
        {
          ...parseHeaders(DEFAULT_HEADERS),
          ...providerDefaultHeaders("", baseUrl),
          ...parseHeaders(req.headers ?? current.llm.headers)
        },
        { requestId: (0, import_node_crypto2.randomUUID)(), timestamp: (/* @__PURE__ */ new Date()).toISOString(), model }
      )
    };
    if (apiKey) {
      if (isAnthropic) {
        headers["x-api-key"] = apiKey;
        headers["anthropic-version"] = "2023-06-01";
      } else {
        headers.authorization = "Bearer " + apiKey;
      }
    }
    const body = isAnthropic ? { model, max_tokens: 16, messages: [{ role: "user", content: "ping" }] } : { model, max_tokens: 16, stream: false, messages: [{ role: "user", content: "ping" }] };
    const resp = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: controller.signal
    });
    const text = await resp.text();
    const latencyMs = Date.now() - startedAt;
    if (!resp.ok) {
      return { ok: false, latencyMs, model, error: `HTTP ${resp.status}\uFF1A${text.slice(0, 300)}` };
    }
    return { ok: true, latencyMs, model };
  } catch (err) {
    const message = err instanceof Error ? err.name === "AbortError" ? "\u8BF7\u6C42\u8D85\u65F6" : err.message : String(err);
    return { ok: false, model, error: message };
  } finally {
    clearTimeout(timer);
  }
}

// packages/mobile-host/src/modelProbeRoutes.ts
async function handleModelProbeRoutes(deps) {
  const { pathname, method, readBody, sendJson: sendJson2, res } = deps;
  if (pathname === "/api/models/fetch") {
    if (method !== "POST") {
      sendJson2(res, 405, { error: "\u65B9\u6CD5\u4E0D\u5141\u8BB8" });
      return true;
    }
    const body = await readBody();
    const baseUrl = typeof body.baseUrl === "string" ? body.baseUrl : "";
    if (!baseUrl.trim()) {
      sendJson2(res, 400, { error: "\u7F3A\u5C11 Base URL" });
      return true;
    }
    const listed = await fetchModelsFrom({
      baseUrl,
      ...typeof body.apiKey === "string" && body.apiKey ? { apiKey: body.apiKey } : {},
      ...typeof body.apiFormat === "string" ? { apiFormat: body.apiFormat } : {},
      ...typeof body.headers === "string" ? { headers: body.headers } : {}
    });
    const models = listed.models.map((row) => {
      const spec = enrichModelSpec({ id: row.id, ...row.raw ?? {} }, { baseUrl: baseUrl.trim() });
      return {
        id: spec.id || row.id,
        ...row.ownedBy ? { ownedBy: row.ownedBy } : {},
        ...spec.contextWindow !== void 0 ? { contextWindow: spec.contextWindow } : {},
        ...spec.maxOutput !== void 0 ? { maxOutputTokens: spec.maxOutput } : {},
        ...spec.vision !== void 0 ? { vision: spec.vision } : {},
        ...spec.thinking !== void 0 ? { thinking: spec.thinking } : {},
        ...spec.thinkingEfforts && spec.thinkingEfforts.length > 0 ? { thinkingEfforts: spec.thinkingEfforts } : {}
      };
    });
    sendJson2(res, 200, {
      ok: true,
      supported: listed.supported,
      ...listed.reason ? { reason: listed.reason } : {},
      models
    });
    return true;
  }
  if (pathname === "/api/models/headers") {
    if (method !== "POST") {
      sendJson2(res, 405, { error: "\u65B9\u6CD5\u4E0D\u5141\u8BB8" });
      return true;
    }
    const body = await readBody();
    sendJson2(res, 200, {
      ok: true,
      headers: previewHeaders({
        baseUrl: typeof body.baseUrl === "string" ? body.baseUrl : "",
        ...typeof body.providerName === "string" ? { providerName: body.providerName } : {},
        ...typeof body.headers === "string" ? { headers: body.headers } : {}
      })
    });
    return true;
  }
  return false;
}

// packages/mobile-host/src/kernelSocket.ts
function installKernelUpgrade(deps, server) {
  const {
    wsServer,
    auth,
    kernelWsPath,
    terminalWsPath,
    bearerFrom: bearerFrom2,
    validSessionId: validSessionId2,
    attachKernel,
    attachTerminal,
    onTerminalOpen,
    onTerminalClose
  } = deps;
  server.on("upgrade", (req, socket, head) => {
    let url;
    try {
      url = new URL(req.url ?? "/", "http://localhost");
    } catch {
      socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
      socket.destroy();
      return;
    }
    const token = url.searchParams.get("token") ?? bearerFrom2(req.headers.authorization) ?? void 0;
    if (!auth.verify(token)) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }
    if (url.pathname !== kernelWsPath && url.pathname !== terminalWsPath) {
      socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
      socket.destroy();
      return;
    }
    const rawSession = url.searchParams.get("sessionId");
    const wsSessionId = rawSession === null ? void 0 : validSessionId2(rawSession);
    if (rawSession !== null && !wsSessionId) {
      socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
      socket.destroy();
      return;
    }
    wsServer.handleUpgrade(req, socket, head, (ws) => {
      if (url.pathname === terminalWsPath) {
        onTerminalOpen(ws);
        ws.on("close", () => onTerminalClose(ws));
        attachTerminal(ws, wsSessionId);
        return;
      }
      attachKernel(ws, wsSessionId, deps.parseCursor(url.searchParams.get("cursor")));
    });
  });
}

// packages/mobile-host/src/auth.ts
var import_node_crypto3 = require("node:crypto");
var import_node_fs4 = __toESM(require("node:fs"), 1);
var import_node_path6 = __toESM(require("node:path"), 1);
function sameSecret(a, b) {
  const da = (0, import_node_crypto3.createHash)("sha256").update(a).digest();
  const db = (0, import_node_crypto3.createHash)("sha256").update(b).digest();
  return (0, import_node_crypto3.timingSafeEqual)(da, db);
}
function loadOrCreateToken(dataDir) {
  const file = import_node_path6.default.join(dataDir, "mobile-token.json");
  try {
    const parsed = JSON.parse(import_node_fs4.default.readFileSync(file, "utf8"));
    if (typeof parsed.token === "string" && parsed.token.length >= 32) return parsed.token;
  } catch {
  }
  const token = (0, import_node_crypto3.randomBytes)(32).toString("base64url");
  try {
    import_node_fs4.default.mkdirSync(dataDir, { recursive: true });
    import_node_fs4.default.writeFileSync(
      file,
      JSON.stringify({ token, createdAt: (/* @__PURE__ */ new Date()).toISOString() }) + "\n",
      { mode: 384 }
    );
    try {
      import_node_fs4.default.chmodSync(file, 384);
    } catch {
    }
  } catch {
  }
  return token;
}
var HostAuth = class {
  token;
  pairingCode;
  pairingUsed = false;
  constructor(dataDir, init = {}) {
    this.pairingCode = init.pairingCode ?? String((0, import_node_crypto3.randomInt)(1e5, 1e6));
    this.token = init.token ?? loadOrCreateToken(dataDir);
  }
  /** 本次启动的配对码（CLI 打印给用户）。 */
  get code() {
    return this.pairingCode;
  }
  /** token 明文（仅本进程使用：启动回执/测试断言；绝不写日志、不随网络响应外发）。 */
  get tokenValue() {
    return this.token;
  }
  /** 配对码换 token：错码或已用过的码一律 null（单次失效）。 */
  pair(code) {
    if (this.pairingUsed) return null;
    if (!sameSecret(code, this.pairingCode)) return null;
    this.pairingUsed = true;
    return this.token;
  }
  /** 校验请求携带的 token（Bearer 或 ?token=）。 */
  verify(candidate) {
    if (typeof candidate !== "string" || candidate.length === 0) return false;
    return sameSecret(candidate, this.token);
  }
};

// packages/mobile-host/src/llm.ts
function mobileLlmInfo(mode, config) {
  if (mode === "mock") return { mode, configured: true };
  return {
    mode,
    ...config?.model ? { model: config.model } : {},
    ...config?.baseUrl ? { baseUrl: config.baseUrl } : {},
    configured: config?.configured ?? false
  };
}
function describeMobileLlm(info) {
  if (info.mode === "mock") return "LLM mode=mock\uFF08\u6D4B\u8BD5\u6CE8\u5165\uFF09";
  const parts = ["LLM mode=" + info.mode];
  if (info.model) parts.push("model=" + info.model);
  if (info.baseUrl) parts.push("baseUrl=" + info.baseUrl);
  return parts.join(" ");
}

// packages/mobile-host/src/memory.ts
var import_node_fs5 = __toESM(require("node:fs"), 1);
var import_node_path7 = __toESM(require("node:path"), 1);
var WORKSPACE = "default";
var AGENT = "loopsoar-mobile";
var HostMemory = class {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.file = import_node_path7.default.join(dataDir, "memory.json");
    this.store = new MemoryStore({ agentId: AGENT, workspaceId: WORKSPACE });
    this.load();
  }
  file;
  store;
  writeTimer = null;
  load() {
    try {
      const raw = import_node_fs5.default.readFileSync(this.file, "utf8");
      const parsed = JSON.parse(raw);
      this.store.restore(parsed);
    } catch {
    }
  }
  /** 延迟落盘：连续写入合并成一次，避免工具循环里每条都写盘。 */
  scheduleSave() {
    if (this.writeTimer) return;
    this.writeTimer = setTimeout(() => {
      this.writeTimer = null;
      this.flush();
    }, 800);
    this.writeTimer.unref?.();
  }
  flush() {
    try {
      import_node_fs5.default.mkdirSync(this.dataDir, { recursive: true });
      const tmp = this.file + ".tmp";
      import_node_fs5.default.writeFileSync(tmp, JSON.stringify(this.store.snapshot()), "utf8");
      import_node_fs5.default.renameSync(tmp, this.file);
    } catch {
    }
  }
  add(text, opts = {}) {
    const result = this.store.write([
      {
        content: text,
        category: opts.category ?? "fact",
        tags: opts.tags ?? [],
        ...opts.importance !== void 0 ? { importance: opts.importance } : {},
        source: opts.source ?? "user",
        layer: "semantic",
        workspaceId: WORKSPACE,
        provenance: { trust: "user", capturedBy: "user", workspaceId: WORKSPACE }
      }
    ]);
    this.scheduleSave();
    return result.added;
  }
  remove(id) {
    const ok2 = this.store.remove(id);
    if (ok2) this.scheduleSave();
    return ok2;
  }
  list(query, limit = 50) {
    if (query && query.trim()) {
      return this.store.recall(query, limit, { workspaceId: WORKSPACE }).map(({ fact, score }) => this.toItem(fact, score));
    }
    return this.store.list({ workspaceId: WORKSPACE }).slice(0, limit).map((fact) => this.toItem(fact));
  }
  toItem(fact, score) {
    return {
      id: fact.id,
      text: fact.content,
      tags: [...fact.tags],
      createdAt: fact.timestamp,
      category: fact.category,
      ...score !== void 0 ? { score } : {}
    };
  }
  /** 注入提示词的召回文本；没有命中就返回空串（不占上下文）。 */
  promptFor(userText, limit = 5) {
    const hits = this.store.recall(userText, limit, { workspaceId: WORKSPACE });
    if (hits.length === 0) return "";
    const lines = hits.map(({ fact }, index) => `${index + 1}. ${fact.content}`);
    return `\u3010\u8BB0\u5FC6\u53EC\u56DE\u3011\u4EE5\u4E0B\u662F\u4E0E\u672C\u8F6E\u76F8\u5173\u7684\u65E2\u5F80\u8BB0\u5FC6\uFF08\u53EF\u80FD\u8FC7\u65F6\uFF0C\u9700\u8981\u65F6\u7528 memory_search \u590D\u67E5\uFF09\uFF1A
${lines.join("\n")}`;
  }
  stats() {
    return { total: this.store.size() };
  }
};

// packages/mobile-host/src/protocol.ts
var MOBILE_HOST_PROTOCOL_VERSION = 2;
var MOBILE_HOST_SERVICE = "loopsoar-mobile-host";
var MOBILE_HOST_DEFAULT_PORT = 8787;
var MOBILE_HOST_EVENT_PAGE_DEFAULT = 500;
var MOBILE_HOST_EVENT_PAGE_MAX = 2e3;
var MOBILE_HOST_WS_FLUSH_MS = 16;
var MOBILE_HOST_WS_MAX_BATCH = 64;
var MOBILE_HOST_BODY_LIMIT_BYTES = 1024 * 1024;
var MOBILE_HOST_TERMINAL_INPUT_CHUNK_BYTES = 16 * 1024;
var MOBILE_HOST_APP_VERSION = "0.0.2";
var KERNEL_WS_PATH = "/ws";
var TERMINAL_WS_PATH = "/ws/terminal";

// packages/mobile-host/src/recovery.ts
function recoverInterruptedRuns(deps) {
  const summary = { checked: 0, recovered: 0, appended: 0, failed: 0 };
  for (const sessionId of deps.sessionIds) {
    summary.checked += 1;
    try {
      const stored = deps.runLog.read(sessionId);
      if (stored.events.length === 0) continue;
      const { health, pending } = planRecovery(stored.events, sessionId);
      if (pending.length === 0) continue;
      for (const event of pending) {
        deps.kernel.log.append(
          event.type,
          sessionId,
          event.data,
          {
            ...event.turn !== void 0 ? { turn: event.turn } : {},
            ...event.step !== void 0 ? { step: event.step } : {}
          }
        );
        summary.appended += 1;
      }
      summary.recovered += 1;
      try {
        deps.onRecovered?.({ sessionId, appended: pending.length, openToolCalls: health.openToolCalls.length });
      } catch {
      }
    } catch (err) {
      summary.failed += 1;
      try {
        deps.onError?.(sessionId, err);
      } catch {
      }
    }
  }
  return summary;
}

// packages/mobile-host/src/runLog.ts
var import_node_fs6 = __toESM(require("node:fs"), 1);
var import_node_path8 = __toESM(require("node:path"), 1);

// packages/mobile-host/src/sessionId.ts
var SESSION_ID_MAX_LENGTH = 120;
function sanitizeSessionId(id) {
  if (typeof id !== "string") return null;
  if (id.length === 0 || id.length > SESSION_ID_MAX_LENGTH) return null;
  if (id === "." || id === "..") return null;
  if (!SESSION_ID_RE.test(id)) return null;
  return id;
}

// packages/mobile-host/src/runLog.ts
var RunLogStore = class {
  dir;
  streams = /* @__PURE__ */ new Map();
  stats = { written: 0, skipped: 0, conflicts: 0, failed: 0 };
  constructor(dataDir) {
    this.dir = import_node_path8.default.join(dataDir, "runs");
    import_node_fs6.default.mkdirSync(this.dir, { recursive: true });
  }
  fileOf(sessionId) {
    return import_node_path8.default.join(this.dir, sanitizeSessionId(sessionId) + ".jsonl");
  }
  /** 读取某会话的完整运行日志（含坏行与缺口，交给调用方决定怎么呈现）。 */
  read(sessionId) {
    const file = this.fileOf(sessionId);
    if (!import_node_fs6.default.existsSync(file)) return { events: [], corrupt: [], lastSeq: 0, gaps: [] };
    try {
      return readJournal(import_node_fs6.default.readFileSync(file, "utf8"));
    } catch (err) {
      return {
        events: [],
        corrupt: [{ line: 0, error: "\u8BFB\u53D6\u5931\u8D25\uFF1A" + (err instanceof Error ? err.message : String(err)) }],
        lastSeq: 0,
        gaps: []
      };
    }
  }
  /** 磁盘上有日志的会话 id（启动恢复的扫描范围：没有日志 = 没跑过 = 不用管）。 */
  sessionIds() {
    try {
      const ids = [];
      for (const entry of import_node_fs6.default.readdirSync(this.dir)) {
        if (!entry.endsWith(".jsonl")) continue;
        const id = sanitizeSessionId(entry.slice(0, entry.length - ".jsonl".length));
        if (id !== null) ids.push(id);
      }
      return ids.sort();
    } catch {
      return [];
    }
  }
  /** 取某会话的追加器（惰性建立；已有内容时以磁盘现状做去重基线）。 */
  stream(sessionId) {
    const existing = this.streams.get(sessionId);
    if (existing) return existing;
    const file = this.fileOf(sessionId);
    const sink = {
      append: (line) => {
        try {
          import_node_fs6.default.appendFileSync(file, line, "utf8");
        } catch {
          this.stats.failed += 1;
        }
      },
      size: () => {
        try {
          return import_node_fs6.default.statSync(file).size;
        } catch {
          return 0;
        }
      }
    };
    let baseline = [];
    try {
      baseline = this.read(sessionId).events;
    } catch {
      baseline = [];
    }
    const created = appendEventStream(sink, { existing: baseline });
    this.streams.set(sessionId, created);
    return created;
  }
  /** 把内存事件与磁盘日志对齐（启动恢复 / 崩溃后补写）。 */
  reconcile(sessionId, events) {
    const disk = this.read(sessionId).events;
    const plan = planAppend(disk, events);
    if (plan.write.length > 0) {
      const stream = this.stream(sessionId);
      for (const event of plan.write) stream.push(event);
    }
    this.stats.written += plan.write.length;
    this.stats.skipped += plan.skipped;
    this.stats.conflicts += plan.conflicts;
    return { written: plan.write.length, skipped: plan.skipped, conflicts: plan.conflicts };
  }
  /** 订阅内核日志并持续追加（返回取消函数）。 */
  attach(kernel) {
    const off = kernel.log.subscribe((event) => {
      try {
        this.stream(event.sessionId).push(event);
      } catch {
        this.stats.failed += 1;
      }
    }, { cursor: kernel.log.lastSeq() });
    return off;
  }
  statsSnapshot() {
    const totals = { ...this.stats };
    for (const stream of this.streams.values()) {
      const s = stream.stats();
      totals.written += s.written;
      totals.skipped += s.skipped;
      totals.conflicts += s.conflicts;
    }
    return totals;
  }
  /** 会话删除时清理文件与缓存（避免下次同名会话继承旧日志）。 */
  drop(sessionId) {
    this.streams.delete(sessionId);
    try {
      const file = this.fileOf(sessionId);
      if (import_node_fs6.default.existsSync(file)) import_node_fs6.default.rmSync(file, { force: true });
      return true;
    } catch {
      return false;
    }
  }
};

// packages/mobile-host/src/rules.ts
var import_node_fs7 = __toESM(require("node:fs"), 1);
var import_node_path9 = __toESM(require("node:path"), 1);

// packages/core/dist/rules/document.js
var NEGATIVE = /(不要|禁止|不得|不能|不允许|严禁|别再|请勿|绝不|never|do not|don't|must not|cannot|can't)/i;
var POSITIVE = /(必须|只能|一律|务必|始终|总是|must|always|only|required|shall)/i;
var MODAL = /(必须|只能|禁止|不得|不能|不允许|严禁|一律|务必|绝不|不要|不准|应该|应当|请|别再|始终|总是|must|should|never|always|only|do not|don't|cannot|can't|required|shall)/gi;
var PUNCT = /[\s，,。.!！?？:：;；"'“”‘’()（）\[\]【】]/g;
var QUESTION = /(吗|呢|是否|能不能|可不可以|要不要|为什么|怎么|如何|什么|哪|\?|？)$/;
var HYPOTHETICAL = /^(如果|假如|假设|为什么|怎么|如何|是否|能不能|要不要)/;
function stripRuleLine(raw) {
  return raw.replace(/^\s*[-*]\s*/, "").trim();
}
function ruleDocumentKey(text) {
  return text.toLowerCase().replace(PUNCT, "").replace(MODAL, "").replace(PUNCT, "").trim();
}
function rulePolarity(text) {
  if (NEGATIVE.test(text))
    return "negative";
  if (POSITIVE.test(text))
    return "positive";
  return "neutral";
}
function isCandidateLine(text) {
  if (text.length < 4)
    return false;
  if (/^#/.test(text) || /^\x60{3}/.test(text) || /^<!--/.test(text))
    return false;
  if (/^(?:[-*]\s*)?\[[ xX]\]/.test(text))
    return false;
  if (QUESTION.test(text) || HYPOTHETICAL.test(text))
    return false;
  return true;
}
function parseRuleDocument(text, options = {}) {
  const maxLength = options.maxLength ?? 240;
  const out = [];
  let inFence = false;
  for (const raw of text.split(/\r?\n/)) {
    const stripped = stripRuleLine(raw);
    if (/^\x60{3}/.test(stripped)) {
      inFence = !inFence;
      continue;
    }
    if (inFence)
      continue;
    const line = stripped;
    if (!line || line.length > maxLength || !isCandidateLine(line))
      continue;
    const key = ruleDocumentKey(line);
    out.push({ text: line, key, polarity: rulePolarity(line), raw: line });
  }
  return out;
}

// packages/core/dist/rules/guard.js
var WRITE_NEGATION = /(不要|禁止|不得|不能|不允许|严禁|别再|请勿)\s*(修改|编辑|写入|写|改|动|碰|删除|删)?/;
var READ_NEGATION = /(不要|禁止|不得|不能|不允许|严禁|别再|请勿)\s*(读取|读|查看|打开)/;
var EN_WRITE = /(?:never|do not|don't|must not|cannot|can't)\s+(?:edit|modify|write|change|touch|delete)\s+(?:files?\s+in\s+|the\s+)?([^\s,.;]+)/i;
var EN_READ = /(?:never|do not|don't|must not|cannot|can't)\s+(?:read|open|view)\s+(?:the\s+)?([^\s,.;]+)/i;
var KNOWN_DIRS = /* @__PURE__ */ new Set(["dist", "build", "node_modules", "coverage", ".git", ".next", "out", "target", "vendor", "release"]);
function cleanPath(raw) {
  let value = raw.trim().replace(/^["'\u0060“”‘’「」]+|["'\u0060“”‘’「」]+$/g, "");
  value = value.replace(/[。.!！?？；;，,：:)\]】」]+$/g, "").replace(/^\.\//, "");
  if (!value || value.includes(".."))
    return null;
  if (/[\p{Script=Han}]/u.test(value))
    return null;
  if (value.endsWith("/**"))
    value = value.slice(0, -3);
  if (!value)
    return null;
  const first = value.split("/")[0];
  const looksLikePath = value.includes("/") || value.startsWith(".") || value.includes("*") || KNOWN_DIRS.has(first);
  return looksLikePath ? value.replace(/\\/g, "/") : null;
}
function pathFromWriteRule(text) {
  const zh = text.match(WRITE_NEGATION);
  if (zh) {
    const after = text.slice((zh.index ?? 0) + zh[0].length).replace(/^(在|对|把|将)?\s*/, "");
    const token = after.match(/^([^\s，,。；;]+)/)?.[1] ?? "";
    const path22 = cleanPath(token);
    if (path22)
      return path22;
  }
  const en = text.match(EN_WRITE);
  return en ? cleanPath(en[1]) : null;
}
function pathFromReadRule(text) {
  const zh = text.match(READ_NEGATION);
  if (zh) {
    const after = text.slice((zh.index ?? 0) + zh[0].length).replace(/^(在|对|把|将)?\s*/, "");
    const token = after.match(/^([^\s，,。；;]+)/)?.[1] ?? "";
    const path22 = cleanPath(token);
    if (path22)
      return path22;
  }
  const en = text.match(EN_READ);
  return en ? cleanPath(en[1]) : null;
}
function compileRuleGuards(sources) {
  const out = [];
  let index = 0;
  for (const source of sources) {
    for (const line of parseRuleDocument(source.text)) {
      const text = line.text;
      const writePath = pathFromWriteRule(text);
      if (writePath) {
        out.push({ id: "g" + String(++index), rule: text, path: writePath, actions: ["write"] });
        continue;
      }
      const readPath = pathFromReadRule(text);
      if (readPath) {
        out.push({ id: "g" + String(++index), rule: text, path: readPath, actions: ["read"] });
      }
    }
  }
  return out;
}
function normalize(value) {
  return value.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/g, "");
}
function relativeToRoot(target, root) {
  const t = normalize(target);
  if (!isAbsolute(t) || !root)
    return t;
  const r = normalize(root);
  return t.toLowerCase().startsWith(r.toLowerCase() + "/") ? t.slice(r.length + 1) : t;
}
function isAbsolute(value) {
  return value.startsWith("/") || /^[a-zA-Z]:\//.test(value);
}
function globMatch(pattern, target) {
  const escaped = pattern.replace(/[.*+?^(){}|[\]\\$]/g, "\\$&").replace(/\*\*/g, "__DOUBLE__").replace(/\*/g, "[^/]*").replace(/__DOUBLE__/g, ".*");
  return new RegExp("^" + escaped + "$", "i").test(target);
}
function matches(guardPath, target) {
  const g = normalize(guardPath);
  const t = normalize(target);
  if (g.includes("*"))
    return globMatch(g, t) || globMatch(g + "/**", t);
  if (t === g)
    return true;
  if (t.startsWith(g + "/"))
    return true;
  if (!g.includes("/") && t.endsWith("/" + g))
    return true;
  return false;
}
function targetOf(req) {
  if (req.target)
    return req.target;
  const args = req.args ?? {};
  for (const key of ["path", "file_path", "filename", "file"]) {
    const value = args[key];
    if (typeof value === "string" && value.trim())
      return value;
  }
  if (Array.isArray(args.paths)) {
    const first = args.paths.find((item) => typeof item === "string" && item.trim());
    if (typeof first === "string")
      return first;
  }
  return null;
}
function checkRuleGuards(guards, req) {
  const kind = (req.kind ?? "").toLowerCase();
  const target = targetOf(req);
  if (!target)
    return null;
  const relativeTarget = relativeToRoot(target, req.workspaceRoot);
  for (const guard of guards) {
    if (guard.actions.includes("write") && kind === "write" && matches(guard.path, relativeTarget)) {
      return { action: "deny", reason: "\u89C4\u5219\u300C" + guard.rule + "\u300D\u7981\u6B62\u5199\u5165 " + guard.path, rule: guard.rule, guard };
    }
    if (guard.actions.includes("read") && kind === "read" && matches(guard.path, relativeTarget)) {
      return { action: "deny", reason: "\u89C4\u5219\u300C" + guard.rule + "\u300D\u7981\u6B62\u8BFB\u53D6 " + guard.path, rule: guard.rule, guard };
    }
  }
  return null;
}

// packages/core/dist/rules/commandGuard.js
var MANAGERS = ["pnpm", "npm", "yarn", "bun"];
var ONLY = /(?:只能|只准|仅能|only)\s*(?:使用|用)?\s*(pnpm|npm|yarn|bun)/i;
var BAN = /(?:不要|禁止|不能|不允许|严禁|never|do not|don't)\s*(?:使用|用)?\s*(npm|yarn|pnpm|bun)/i;
function compileCommandGuards(sources) {
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  let index = 0;
  for (const source of sources) {
    for (const line of parseRuleDocument(source.text)) {
      const text = line.text;
      const only = text.match(ONLY);
      if (only) {
        const allowed = only[1].toLowerCase();
        const managers = MANAGERS.filter((manager) => manager !== allowed);
        const key = "only:" + allowed;
        if (!seen.has(key)) {
          seen.add(key);
          out.push({ id: "cg" + String(++index), rule: text, managers });
        }
        continue;
      }
      const ban = text.match(BAN);
      if (ban) {
        const manager = ban[1].toLowerCase();
        const key = "ban:" + manager;
        if (!seen.has(key)) {
          seen.add(key);
          out.push({ id: "cg" + String(++index), rule: text, managers: [manager] });
        }
      }
    }
  }
  return out;
}
function checkCommandGuards(guards, command) {
  if (!command || guards.length === 0)
    return null;
  const found = /* @__PURE__ */ new Set();
  for (const match of command.matchAll(/\b(pnpm|npm|yarn|bun)\b/gi)) {
    found.add(match[1].toLowerCase());
  }
  if (found.size === 0)
    return null;
  for (const guard of guards) {
    for (const manager of guard.managers) {
      if (found.has(manager)) {
        return {
          action: "deny",
          reason: "\u89C4\u5219\u300C" + guard.rule + "\u300D\u7981\u6B62\u4F7F\u7528 " + manager,
          rule: guard.rule,
          manager
        };
      }
    }
  }
  return null;
}

// packages/mobile-host/src/rules.ts
var RULE_FILES = ["AGENTS.md", "agents.md", import_node_path9.default.join(".loopsoar", "AGENTS.md")];
var MAX_RULE_BYTES = 64 * 1024;
var EMPTY = { sources: [], guards: [], commandGuards: [], prompt: "" };
function loadRules(workspaceRoot) {
  const sources = [];
  for (const relative of RULE_FILES) {
    const file = import_node_path9.default.resolve(workspaceRoot, relative);
    try {
      const stat2 = import_node_fs7.default.statSync(file);
      if (!stat2.isFile() || stat2.size > MAX_RULE_BYTES) continue;
      const text = import_node_fs7.default.readFileSync(file, "utf8");
      if (text.trim().length === 0) continue;
      sources.push({ id: relative, text });
    } catch {
    }
  }
  if (sources.length === 0) return EMPTY;
  const guards = compileRuleGuards(sources);
  const commandGuards = compileCommandGuards(sources);
  const prompt = [
    "\u3010\u9879\u76EE\u89C4\u5219\uFF08AGENTS.md\uFF09\u3011\u4EE5\u4E0B\u89C4\u5219\u6765\u81EA\u5DE5\u4F5C\u533A\uFF0C\u5FC5\u987B\u9075\u5B88\uFF1B\u8FDD\u53CD\u89C4\u5219\u7684\u8C03\u7528\u4F1A\u88AB\u76F4\u63A5\u62D2\u7EDD\uFF1A",
    ...sources.map((source) => "\u2014 " + source.id + " \u2014\n" + source.text.trim())
  ].join("\n\n");
  return { sources, guards, commandGuards, prompt };
}
function guardToolCall(rules, input) {
  if (rules.guards.length === 0 && rules.commandGuards.length === 0) return null;
  if (rules.guards.length > 0) {
    const decision = checkRuleGuards(rules.guards, {
      toolName: input.toolName,
      args: input.args,
      ...input.kind ? { kind: input.kind } : {},
      ...input.target ? { target: input.target } : {},
      workspaceRoot: input.workspaceRoot
    });
    if (decision) return { action: "deny", reason: decision.reason, rule: decision.rule };
  }
  if (input.kind === "terminal" && rules.commandGuards.length > 0) {
    const command = typeof input.args.command === "string" ? input.args.command : typeof input.args.cmd === "string" ? input.args.cmd : "";
    if (command) {
      const decision = checkCommandGuards(rules.commandGuards, command);
      if (decision) return { action: "deny", reason: decision.reason, rule: decision.rule };
    }
  }
  return null;
}

// packages/mobile-host/src/sessionMeta.ts
var import_node_fs8 = __toESM(require("node:fs"), 1);
var import_node_path10 = __toESM(require("node:path"), 1);
var SessionMetaStore = class {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.file = import_node_path10.default.join(dataDir, "sessions.json");
    try {
      const parsed = JSON.parse(import_node_fs8.default.readFileSync(this.file, "utf8"));
      if (parsed && typeof parsed === "object") this.data = parsed;
    } catch {
    }
  }
  file;
  data = {};
  get(sessionId) {
    return this.data[sessionId] ?? {};
  }
  list() {
    return { ...this.data };
  }
  patch(sessionId, patch) {
    const next = { ...this.data[sessionId] ?? {}, ...patch };
    this.data[sessionId] = next;
    this.save();
    return next;
  }
  /** 软删除：保留 meta 用于「已删除」判断，journal 由调用方清理。 */
  markDeleted(sessionId) {
    this.patch(sessionId, { deletedAt: Date.now() });
  }
  restore(sessionId) {
    const current = this.data[sessionId];
    if (!current) return;
    delete current.deletedAt;
    this.save();
  }
  save() {
    try {
      import_node_fs8.default.mkdirSync(this.dataDir, { recursive: true });
      const tmp = this.file + ".tmp";
      import_node_fs8.default.writeFileSync(tmp, JSON.stringify(this.data, null, 2) + "\n", "utf8");
      import_node_fs8.default.renameSync(tmp, this.file);
    } catch {
    }
  }
};

// packages/mobile-host/src/workspaces.ts
var import_node_fs9 = __toESM(require("node:fs"), 1);
var import_node_path11 = __toESM(require("node:path"), 1);
var DEFAULT_WORKSPACE_ID2 = "default";
var NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,39}$/u;
var REGISTRY_FILE = "workspaces.json";
function badRequest(message) {
  return Object.assign(new Error(message), { statusCode: 400 });
}
function toPosixRelative(raw) {
  const unified = raw.trim().replace(/\\/g, "/");
  const parts = [];
  for (const part of unified.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") return "";
    parts.push(part);
  }
  return parts.join("/");
}
function resolveInside(rootDir, id) {
  if (!id || id === DEFAULT_WORKSPACE_ID2) return null;
  const relative = toPosixRelative(id);
  if (!relative) return null;
  const target = import_node_path11.default.resolve(rootDir, relative);
  if (target === rootDir) return null;
  if (!target.startsWith(rootDir + import_node_path11.default.sep)) return null;
  return target;
}
var WorkspaceStore = class {
  rootDir;
  registryPath;
  /** 已登记的相对路径（"/" 分隔，去重、去越界）。 */
  registered;
  constructor(rootDir, dataDir) {
    this.rootDir = import_node_path11.default.resolve(rootDir);
    this.registryPath = import_node_path11.default.join(import_node_path11.default.resolve(dataDir), REGISTRY_FILE);
    this.registered = this.readRegistry();
  }
  /**
   * 读登记表。
   * 坏文件（手改坏了、写到一半掉电）不该让整个工作区列表炸掉：
   * 一律当作「还没有登记过」，下次 add 再覆盖写入。
   */
  readRegistry() {
    let parsed;
    try {
      parsed = JSON.parse(import_node_fs9.default.readFileSync(this.registryPath, "utf8"));
    } catch {
      return [];
    }
    const list = Array.isArray(parsed) ? parsed : [];
    const out = [];
    for (const item of list) {
      if (typeof item !== "string") continue;
      const relative = toPosixRelative(item);
      if (!relative) continue;
      if (out.includes(relative)) continue;
      out.push(relative);
    }
    return out;
  }
  writeRegistry() {
    import_node_fs9.default.mkdirSync(import_node_path11.default.dirname(this.registryPath), { recursive: true });
    import_node_fs9.default.writeFileSync(this.registryPath, JSON.stringify(this.registered, null, 2) + "\n", "utf8");
  }
  /** 默认 + 根下一层子目录 ∪ 登记表（按 id 去重；登记项即使不是直接子目录也列出）。 */
  list() {
    const items = [
      { id: DEFAULT_WORKSPACE_ID2, name: "\u9ED8\u8BA4", path: this.rootDir, exists: true }
    ];
    const seen = /* @__PURE__ */ new Set([DEFAULT_WORKSPACE_ID2]);
    let entries = [];
    try {
      entries = import_node_fs9.default.readdirSync(this.rootDir, { withFileTypes: true });
    } catch {
      entries = [];
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith(".")) continue;
      if (seen.has(entry.name)) continue;
      seen.add(entry.name);
      items.push({
        id: entry.name,
        name: entry.name,
        path: import_node_path11.default.join(this.rootDir, entry.name),
        exists: true
      });
    }
    for (const relative of this.registered) {
      if (seen.has(relative)) continue;
      const absolute = resolveInside(this.rootDir, relative);
      if (!absolute) continue;
      seen.add(relative);
      items.push({
        id: relative,
        name: import_node_path11.default.basename(absolute),
        path: absolute,
        exists: isDirectory(absolute)
      });
    }
    return items;
  }
  /**
   * 登记一个「已经存在的目录」为工作区（系统目录选择器的落点）。
   *
   * 与 create() 的分工：create 是「按名字在根下新建」，add 是「把已有目录挂进来」。
   * 校验三条：必须在根内（不能借登记表逃出 sandbox 边界）、不能是根本身、必须是目录。
   * 目录不存在直接报错而不是先登记再显示 exists=false——登记的是用户刚点选的目录，
   * 点了却不存在说明解析错了，悄悄记下来只会让用户下次看到一条点不开的空条目。
   */
  add(rawPath) {
    const trimmed = rawPath.trim();
    if (!trimmed) throw badRequest("\u7F3A\u5C11\u76EE\u5F55\u8DEF\u5F84");
    const absolute = import_node_path11.default.resolve(trimmed);
    if (absolute === this.rootDir) throw badRequest("\u6839\u76EE\u5F55\u5DF2\u662F\u9ED8\u8BA4\u5DE5\u4F5C\u533A\uFF0C\u4E0D\u9700\u8981\u91CD\u590D\u767B\u8BB0");
    if (!absolute.startsWith(this.rootDir + import_node_path11.default.sep)) {
      throw badRequest("\u76EE\u5F55\u4E0D\u5728\u5DE5\u4F5C\u533A\u6839\u5185\uFF1A" + absolute);
    }
    let stat2;
    try {
      stat2 = import_node_fs9.default.statSync(absolute);
    } catch {
      throw badRequest("\u76EE\u5F55\u4E0D\u5B58\u5728\uFF1A" + absolute);
    }
    if (!stat2.isDirectory()) throw badRequest("\u4E0D\u662F\u76EE\u5F55\uFF1A" + absolute);
    const relative = toPosixRelative(import_node_path11.default.relative(this.rootDir, absolute));
    if (!relative) throw badRequest("\u76EE\u5F55\u4E0D\u5728\u5DE5\u4F5C\u533A\u6839\u5185\uFF1A" + absolute);
    if (!this.registered.includes(relative)) {
      this.registered.push(relative);
      this.writeRegistry();
    }
    return { id: relative, name: import_node_path11.default.basename(absolute) || relative, path: absolute, exists: true };
  }
  /**
   * 建工作区。名字直接当目录名，所以必须先校验：
   * 允许中文（用户真的会用中文命名项目），但拒绝分隔符与 ".."。
   */
  create(rawName) {
    const name = rawName.trim();
    if (!NAME_RE.test(name)) {
      throw Object.assign(new Error("\u5DE5\u4F5C\u533A\u540D\u4E0D\u5408\u6CD5\uFF08\u4E0D\u80FD\u542B\u8DEF\u5F84\u5206\u9694\u7B26\uFF0C\u6700\u957F 40 \u5B57\uFF09"), { statusCode: 400 });
    }
    if (name === DEFAULT_WORKSPACE_ID2) {
      throw Object.assign(new Error("\u8BE5\u540D\u5B57\u88AB\u4FDD\u7559"), { statusCode: 400 });
    }
    const target = import_node_path11.default.join(this.rootDir, name);
    const root = this.rootDir;
    const resolved = import_node_path11.default.resolve(target);
    if (resolved !== root && !resolved.startsWith(root + import_node_path11.default.sep)) {
      throw Object.assign(new Error("\u5DE5\u4F5C\u533A\u8DEF\u5F84\u8D8A\u754C"), { statusCode: 400 });
    }
    import_node_fs9.default.mkdirSync(resolved, { recursive: true });
    return { id: name, name, path: resolved, exists: true };
  }
  /** 会话工作根：未知/缺失一律回落到根目录（不抛错，避免一条坏 meta 让会话打不开）。 */
  pathOf(id) {
    if (!id || id === DEFAULT_WORKSPACE_ID2) return this.rootDir;
    const target = resolveInside(this.rootDir, id);
    if (!target) return this.rootDir;
    if (isDirectory(target)) return target;
    return this.rootDir;
  }
};
function isDirectory(target) {
  try {
    return import_node_fs9.default.statSync(target).isDirectory();
  } catch {
    return false;
  }
}

// packages/mobile-host/src/soulStore.ts
var import_node_fs10 = __toESM(require("node:fs"), 1);
var import_node_path12 = __toESM(require("node:path"), 1);
function readJson(file) {
  try {
    return JSON.parse(import_node_fs10.default.readFileSync(file, "utf8"));
  } catch {
    return void 0;
  }
}
function writeJson(file, value) {
  try {
    import_node_fs10.default.mkdirSync(import_node_path12.default.dirname(file), { recursive: true });
    const tmp = file + ".tmp";
    import_node_fs10.default.writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", "utf8");
    import_node_fs10.default.renameSync(tmp, file);
  } catch {
  }
}
function createSoulStore(dataDir) {
  const dir = import_node_path12.default.join(dataDir, "soul");
  const gapsFile = import_node_path12.default.join(dir, "gaps.json");
  const ledgerFile = import_node_path12.default.join(dir, "praxis-ledger.json");
  let gapsCache = readJson(gapsFile) ?? {};
  let ledgerCache = readJson(ledgerFile);
  return {
    gaps: () => gapsCache,
    saveGaps: (next) => {
      gapsCache = next ?? {};
      writeJson(gapsFile, gapsCache);
    },
    ledger: () => ledgerCache,
    saveLedger: (ledger) => {
      ledgerCache = ledger;
      writeJson(ledgerFile, ledger);
    },
    describe: () => ({
      file: dir,
      hasGaps: Object.keys(gapsCache ?? {}).length > 0,
      rules: ledgerCache ? Object.keys(ledgerCache).length : 0
    })
  };
}

// packages/mobile-host/src/skills.ts
var import_node_fs11 = __toESM(require("node:fs"), 1);
var import_node_path13 = __toESM(require("node:path"), 1);
var MAX_FILE_BYTES = 128 * 1024;
function readSkillsIn(dir, source) {
  const out = [];
  let entries;
  try {
    entries = import_node_fs11.default.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const file = import_node_path13.default.join(dir, entry.name, "SKILL.md");
    try {
      const stat2 = import_node_fs11.default.statSync(file);
      if (!stat2.isFile() || stat2.size > MAX_FILE_BYTES) continue;
      const raw = import_node_fs11.default.readFileSync(file, "utf8");
      const parsed = parseSkillMarkdown(raw, entry.name);
      out.push({
        name: parsed.frontmatter.name || entry.name,
        description: parsed.frontmatter.description ?? "",
        source,
        path: file,
        body: parsed.body
      });
    } catch {
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}
var SkillHost = class {
  constructor(dataDir, workspaceRoot) {
    this.dataDir = dataDir;
    this.workspaceRoot = workspaceRoot;
  }
  list() {
    return [
      ...readSkillsIn(import_node_path13.default.join(this.dataDir, "skills"), "data"),
      ...readSkillsIn(import_node_path13.default.join(this.workspaceRoot, ".loopsoar", "skills"), "workspace")
    ];
  }
  get(name) {
    const target = name.trim().toLowerCase();
    return this.list().find((entry) => entry.name.toLowerCase() === target);
  }
  /** 按用户消息挑最多 2 条技能，拼成提示词段（没有命中返回空串）。 */
  promptFor(userText) {
    const text = userText.toLowerCase();
    if (!text.trim()) return "";
    const hits = this.list().map((entry) => {
      const name = entry.name.toLowerCase();
      let score = 0;
      if (text.includes(name)) score += 5;
      for (const token of name.split(/[-_.\s]+/)) {
        if (token.length >= 3 && text.includes(token)) score += 2;
      }
      if (entry.description && text.includes(entry.description.slice(0, 8).toLowerCase())) score += 1;
      return { entry, score };
    }).filter((item) => item.score > 0).sort((a, b) => b.score - a.score).slice(0, 2);
    if (hits.length === 0) return "";
    return [
      "\u3010\u53EF\u7528\u6280\u80FD\u3011\u4EE5\u4E0B\u505A\u6CD5\u4E0E\u7528\u6237\u8BF7\u6C42\u76F8\u5173\uFF0C\u6309\u5176\u4E2D\u7684\u6B65\u9AA4\u6267\u884C\uFF1B\u9700\u8981\u5B8C\u6574\u5185\u5BB9\u65F6\u8C03\u7528 skill_read\uFF1A",
      ...hits.map(({ entry }) => `\u2014 ${entry.name} \u2014
${entry.description || entry.body.slice(0, 600)}`)
    ].join("\n\n");
  }
};

// packages/mobile-host/src/spill.ts
var import_node_fs12 = __toESM(require("node:fs"), 1);
var import_node_path14 = __toESM(require("node:path"), 1);
function sanitizePart(value, fallback) {
  const cleaned = value.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 48);
  return cleaned || fallback;
}
var HostSpillStore = class {
  dir;
  now;
  counter = 0;
  constructor(opts) {
    this.dir = import_node_path14.default.join(opts.dataDir, "spill");
    this.now = opts.now ?? (() => Date.now());
    import_node_fs12.default.mkdirSync(this.dir, { recursive: true });
  }
  /** 同步落盘：ChatService.spillToolResult 用（返回值直接写进模型的截断标注）。 */
  writeSync(input) {
    const name = sanitizePart(input.toolName, "tool");
    this.counter += 1;
    const file = import_node_path14.default.join(this.dir, name + "-" + this.now() + "-" + this.counter + ".txt");
    import_node_fs12.default.writeFileSync(file, input.text, "utf8");
    return file;
  }
  /** 终端 / ExecEngine 用的异步 handler。 */
  handler = async (request) => {
    const file = this.writeSync({
      sessionId: request.sessionId,
      toolName: request.toolName,
      text: request.text
    });
    return { path: file };
  };
  /** ChatService 注入签名（对象参数）。 */
  toolResultSpill = (input) => this.writeSync(input);
  /** 当前 spill 文件数（health/调试用）。 */
  count() {
    try {
      return import_node_fs12.default.readdirSync(this.dir).filter((name) => name.endsWith(".txt")).length;
    } catch {
      return 0;
    }
  }
};

// packages/mobile-host/src/static.ts
var import_node_fs13 = __toESM(require("node:fs"), 1);
var import_node_path15 = __toESM(require("node:path"), 1);
var CONTENT_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8"
};
function contentTypeOf(file) {
  return CONTENT_TYPES[import_node_path15.default.extname(file).toLowerCase()] ?? "application/octet-stream";
}
function serveStatic(req, res, rootDir) {
  if (!rootDir) return false;
  const method = req.method ?? "GET";
  if (method !== "GET" && method !== "HEAD") return false;
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url ?? "/", "http://localhost").pathname);
  } catch {
    pathname = "/";
  }
  const root = import_node_path15.default.resolve(rootDir);
  const relative = pathname.replace(/^\/+/, "");
  const candidate = import_node_path15.default.resolve(root, relative);
  if (candidate !== root && !candidate.startsWith(root + import_node_path15.default.sep)) return false;
  const indexPath = import_node_path15.default.join(root, "index.html");
  let file = candidate;
  try {
    const stat2 = import_node_fs13.default.statSync(candidate);
    if (stat2.isDirectory()) file = import_node_path15.default.join(candidate, "index.html");
  } catch {
    if (import_node_path15.default.extname(candidate) !== "") {
      if (import_node_fs13.default.existsSync(candidate)) {
        file = candidate;
      } else {
        res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        res.end("Not Found");
        return true;
      }
    } else {
      file = indexPath;
    }
  }
  let data;
  try {
    data = import_node_fs13.default.readFileSync(file);
  } catch {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("Not Found");
    return true;
  }
  res.writeHead(200, {
    "content-type": contentTypeOf(file),
    "content-length": String(data.length),
    "cache-control": file.endsWith("index.html") ? "no-cache" : "public, max-age=3600"
  });
  res.end(method === "HEAD" ? void 0 : data);
  return true;
}

// packages/shell-js/dist/lexer.js
var ShellSyntaxError = class extends Error {
  line;
  position;
  constructor(message, line, position) {
    super(message);
    this.line = line;
    this.position = position;
    this.name = "ShellSyntaxError";
  }
};
var OPERATORS = ["&&", "||", ";", "|", "&", "\n"];
function scanCommandSub(line, start, kind) {
  if (kind === "dollar") {
    if (line[start] !== "$" || line[start + 1] !== "(")
      return null;
    let depth = 1;
    let index = start + 2;
    let quote = null;
    while (index < line.length) {
      const ch = line[index];
      if (quote) {
        if (ch === "\\" && quote === '"') {
          index += 2;
          continue;
        }
        if (ch === quote)
          quote = null;
        index += 1;
        continue;
      }
      if (ch === "'" || ch === '"') {
        quote = ch;
        index += 1;
        continue;
      }
      if (ch === "\\") {
        index += 2;
        continue;
      }
      if (ch === "(")
        depth += 1;
      else if (ch === ")") {
        depth -= 1;
        if (depth === 0)
          return { end: index + 1, text: line.slice(start, index + 1) };
      }
      index += 1;
    }
    return null;
  }
  const close = line.indexOf("`", start + 1);
  if (close < 0)
    return null;
  return { end: close + 1, text: line.slice(start, close + 1) };
}
function isBlank(ch) {
  return ch === " " || ch === "	";
}
function isWordBreak(ch) {
  return isBlank(ch) || ch === ";" || ch === "|" || ch === "&" || ch === "<" || ch === ">" || ch === "\n";
}
function tokenize3(line) {
  const tokens = [];
  let index = 0;
  let pendingRedirect = null;
  const pushWord = (word) => {
    if (pendingRedirect) {
      tokens.push({ kind: "redirect", op: pendingRedirect.op, target: word, fd: pendingRedirect.fd });
      pendingRedirect = null;
      return;
    }
    tokens.push(word);
  };
  while (index < line.length) {
    const ch = line[index];
    if (isBlank(ch)) {
      index += 1;
      continue;
    }
    if (ch === "&" && line[index + 1] === ">") {
      if (pendingRedirect)
        throw new ShellSyntaxError("\u91CD\u5B9A\u5411\u7F3A\u5C11\u76EE\u6807\u6587\u4EF6", line, index);
      pendingRedirect = { op: "&>", fd: 1 };
      index += 2;
      continue;
    }
    let matchedOp = null;
    for (const op of OPERATORS) {
      if (line.startsWith(op, index)) {
        matchedOp = op;
        break;
      }
    }
    if (matchedOp) {
      if (pendingRedirect)
        throw new ShellSyntaxError("\u91CD\u5B9A\u5411\u7F3A\u5C11\u76EE\u6807\u6587\u4EF6", line, index);
      tokens.push({ kind: "op", op: matchedOp });
      index += matchedOp.length;
      continue;
    }
    if (ch === ">" || ch === "<") {
      if (pendingRedirect)
        throw new ShellSyntaxError("\u91CD\u5B9A\u5411\u7F3A\u5C11\u76EE\u6807\u6587\u4EF6", line, index);
      let op;
      let width = 1;
      if (line.startsWith(">>", index)) {
        op = ">>";
        width = 2;
      } else {
        op = ch;
      }
      pendingRedirect = { op, fd: ch === "<" ? 0 : 1 };
      index += width;
      continue;
    }
    if (ch >= "0" && ch <= "9") {
      const two = line.slice(index, index + 2);
      if (two === "2>" || line.slice(index, index + 3) === "2>>") {
        const isAppend = line.slice(index, index + 3) === "2>>";
        if (pendingRedirect)
          throw new ShellSyntaxError("\u91CD\u5B9A\u5411\u7F3A\u5C11\u76EE\u6807\u6587\u4EF6", line, index);
        pendingRedirect = { op: isAppend ? "2>>" : "2>", fd: 2 };
        index += isAppend ? 3 : 2;
        continue;
      }
    }
    const parts = [];
    const start = index;
    let raw = "";
    while (index < line.length) {
      const c = line[index];
      if (isWordBreak(c))
        break;
      if (c === "'") {
        const close = line.indexOf("'", index + 1);
        if (close < 0)
          throw new ShellSyntaxError("\u5355\u5F15\u53F7\u6CA1\u6709\u95ED\u5408", line, index);
        const body2 = line.slice(index + 1, close);
        parts.push({ text: body2, quoted: true, expand: false });
        raw += "'" + body2 + "'";
        index = close + 1;
        continue;
      }
      if (c === '"') {
        let cursor = index + 1;
        let body2 = "";
        while (cursor < line.length && line[cursor] !== '"') {
          if (line[cursor] === "\\" && cursor + 1 < line.length) {
            const next = line[cursor + 1];
            if (next === '"' || next === "\\" || next === "$" || next === "`") {
              body2 += next;
              cursor += 2;
              continue;
            }
            body2 += line[cursor];
            body2 += next;
            cursor += 2;
            continue;
          }
          if (line[cursor] === "$" && line[cursor + 1] === "(") {
            const sub = scanCommandSub(line, cursor, "dollar");
            if (sub) {
              body2 += sub.text;
              cursor = sub.end;
              continue;
            }
          }
          if (line[cursor] === "`") {
            const sub = scanCommandSub(line, cursor, "backtick");
            if (sub) {
              body2 += sub.text;
              cursor = sub.end;
              continue;
            }
          }
          body2 += line[cursor];
          cursor += 1;
        }
        if (cursor >= line.length)
          throw new ShellSyntaxError("\u53CC\u5F15\u53F7\u6CA1\u6709\u95ED\u5408", line, index);
        parts.push({ text: body2, quoted: true, expand: true });
        raw += '"' + body2 + '"';
        index = cursor + 1;
        continue;
      }
      if (c === "\\") {
        if (index + 1 < line.length) {
          const next = line[index + 1];
          parts.push({ text: next, quoted: true, expand: false });
          raw += "\\" + next;
          index += 2;
          continue;
        }
        index += 1;
        continue;
      }
      let body = "";
      while (index < line.length && !isWordBreak(line[index])) {
        if (line[index] === "$" && line[index + 1] === "(") {
          const sub = scanCommandSub(line, index, "dollar");
          if (sub) {
            body += sub.text;
            index = sub.end;
            continue;
          }
        }
        if (line[index] === "`") {
          const sub = scanCommandSub(line, index, "backtick");
          if (sub) {
            body += sub.text;
            index = sub.end;
            continue;
          }
        }
        body += line[index];
        index += 1;
      }
      if (body.length > 0) {
        parts.push({ text: body, quoted: false, expand: true });
        raw += body;
      }
    }
    if (parts.length === 0)
      continue;
    pushWord({ kind: "word", parts, raw: raw || parts.map((p) => p.text).join("") });
  }
  if (pendingRedirect)
    throw new ShellSyntaxError("\u91CD\u5B9A\u5411\u7F3A\u5C11\u76EE\u6807\u6587\u4EF6", line, line.length);
  return tokens;
}

// packages/shell-js/dist/parser.js
function parse(line) {
  const tokens = tokenize3(line);
  if (tokens.length === 0)
    return null;
  let index = 0;
  const items = [];
  let trailingBackground = false;
  const peek = () => tokens[index];
  const parsePipeline = () => {
    const commands = [];
    let background = false;
    for (; ; ) {
      const words = [];
      const redirects = [];
      for (; ; ) {
        const token2 = peek();
        if (!token2)
          break;
        if (token2.kind === "word") {
          words.push(token2);
          index += 1;
          continue;
        }
        if (token2.kind === "redirect") {
          redirects.push({ op: token2.op, fd: token2.fd, target: token2.target });
          index += 1;
          continue;
        }
        break;
      }
      if (words.length === 0 && redirects.length === 0) {
        throw new ShellSyntaxError("\u7BA1\u9053\u4E24\u4FA7\u5FC5\u987B\u90FD\u6709\u547D\u4EE4", line, 0);
      }
      commands.push({ kind: "simple", words, redirects });
      const token = peek();
      if (token && token.kind === "op" && token.op === "|") {
        index += 1;
        continue;
      }
      if (token && token.kind === "op" && token.op === "&") {
        index += 1;
        background = true;
      }
      break;
    }
    return { kind: "pipeline", commands, background };
  };
  while (index < tokens.length) {
    const token = peek();
    if (token && token.kind === "op" && (token.op === ";" || token.op === "\n")) {
      index += 1;
      continue;
    }
    const first = parsePipeline();
    const rest = [];
    for (; ; ) {
      const next = peek();
      if (!next || next.kind !== "op")
        break;
      if (next.op === "&&" || next.op === "||") {
        index += 1;
        rest.push({ op: next.op, pipeline: parsePipeline() });
        continue;
      }
      break;
    }
    items.push({ kind: "andor", first, rest });
    const sep = peek();
    if (sep && sep.kind === "op" && sep.op === "&") {
      trailingBackground = true;
      index += 1;
      continue;
    }
    if (sep && sep.kind === "op" && (sep.op === ";" || sep.op === "\n")) {
      index += 1;
      continue;
    }
    if (sep && sep.kind === "op" && (sep.op === "&&" || sep.op === "||")) {
      throw new ShellSyntaxError("\u6B64\u5904\u9700\u8981\u4E00\u4E2A\u547D\u4EE4", line, 0);
    }
  }
  if (items.length === 0)
    return null;
  return { kind: "list", items, background: trailingBackground };
}

// packages/shell-js/dist/expand.js
var import_node_fs14 = __toESM(require("node:fs"), 1);
var import_node_path16 = __toESM(require("node:path"), 1);
var TILDE = "~";
var BACKTICK = String.fromCharCode(96);
function matchParen(text, from) {
  let depth = 1;
  let quote = null;
  for (let index = from; index < text.length; index += 1) {
    const ch = text[index];
    if (quote) {
      if (ch === "\\" && quote === '"') {
        index += 1;
        continue;
      }
      if (ch === quote)
        quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === "(")
      depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0)
        return index;
    }
  }
  return -1;
}
function matchArithmetic(text, from) {
  for (let index = from; index < text.length - 1; index += 1) {
    if (text[index] === ")" && text[index + 1] === ")")
      return index;
  }
  return -1;
}
function evalArithmetic(expr, ctx) {
  const source = substituteVariables(expr, ctx).trim();
  let index = 0;
  const skip = () => {
    while (index < source.length && /\\s/.test(source[index]))
      index += 1;
  };
  const parsePrimary = () => {
    skip();
    if (source[index] === "(") {
      index += 1;
      const value = parseAdd();
      skip();
      if (source[index] === ")")
        index += 1;
      return value;
    }
    if (source[index] === "-") {
      index += 1;
      return -parsePrimary();
    }
    const digits = /^[0-9]+/.exec(source.slice(index));
    if (digits) {
      index += digits[0].length;
      return Number.parseInt(digits[0], 10);
    }
    const name = /^[A-Za-z_][A-Za-z0-9_]*/.exec(source.slice(index));
    if (name) {
      index += name[0].length;
      const value = Number.parseInt(ctx.env[name[0]] ?? "0", 10);
      return Number.isFinite(value) ? value : 0;
    }
    return 0;
  };
  const parseMul = () => {
    let value = parsePrimary();
    for (; ; ) {
      skip();
      const op = source[index];
      if (op !== "*" && op !== "/" && op !== "%")
        return value;
      index += 1;
      const right = parsePrimary();
      if (op === "*")
        value *= right;
      else if (op === "/")
        value = right === 0 ? 0 : Math.trunc(value / right);
      else
        value = right === 0 ? 0 : value % right;
    }
  };
  const parseAdd = () => {
    let value = parseMul();
    for (; ; ) {
      skip();
      const op = source[index];
      if (op !== "+" && op !== "-")
        return value;
      index += 1;
      const right = parseMul();
      value = op === "+" ? value + right : value - right;
    }
  };
  const result = parseAdd();
  return String(Number.isFinite(result) ? result : 0);
}
function substituteVariables(text, ctx) {
  let out = "";
  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index];
    if (ch === BACKTICK) {
      const close = text.indexOf(BACKTICK, index + 1);
      if (close > index && ctx.runSubshell) {
        out += ctx.runSubshell(text.slice(index + 1, close));
        index = close;
        continue;
      }
      out += ch;
      continue;
    }
    if (ch !== "$") {
      out += ch;
      continue;
    }
    if (text[index + 1] === "(" && text[index + 2] === "(") {
      const close = matchArithmetic(text, index + 3);
      if (close > 0) {
        out += evalArithmetic(text.slice(index + 3, close), ctx);
        index = close + 1;
        continue;
      }
    }
    if (text[index + 1] === "(") {
      const close = matchParen(text, index + 2);
      if (close > 0) {
        const inner = text.slice(index + 2, close);
        out += ctx.runSubshell ? ctx.runSubshell(inner) : "$(" + inner + ")";
        index = close;
        continue;
      }
    }
    if (text[index + 1] === "?") {
      out += String(ctx.lastCode ?? 0);
      index += 1;
      continue;
    }
    if (text[index + 1] === "!") {
      out += String(ctx.lastBgPid ?? "");
      index += 1;
      continue;
    }
    if (text[index + 1] === "$") {
      out += String(process.pid);
      index += 1;
      continue;
    }
    if (text[index + 1] === "{") {
      const close = text.indexOf("}", index + 2);
      if (close < 0) {
        out += ch;
        continue;
      }
      const inner = text.slice(index + 2, close);
      const sep = inner.indexOf(":-");
      const name = sep >= 0 ? inner.slice(0, sep) : inner;
      const fallback = sep >= 0 ? inner.slice(sep + 2) : void 0;
      const value = ctx.env[name];
      out += value !== void 0 ? value : fallback ?? "";
      index = close;
      continue;
    }
    const match = /^[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(index + 1));
    if (!match) {
      out += ch;
      continue;
    }
    out += ctx.env[match[0]] ?? "";
    index += match[0].length;
  }
  return out;
}
function expandTilde(text, ctx) {
  if (!text.startsWith(TILDE))
    return text;
  const rest = text.slice(1);
  if (rest === "" || rest.startsWith("/") || rest.startsWith("\\"))
    return ctx.home + rest;
  return text;
}
function glob(word, ctx) {
  if (!/[*?[]/.test(word))
    return null;
  if (word.includes("/") && word.split("/").slice(0, -1).some((seg) => seg.includes("*"))) {
    return null;
  }
  const dir = import_node_path16.default.dirname(word);
  const pattern = import_node_path16.default.basename(word);
  const base = import_node_path16.default.resolve(ctx.cwd, dir);
  let entries;
  try {
    entries = import_node_fs14.default.readdirSync(base);
  } catch {
    return null;
  }
  const regex = globToRegex2(pattern);
  const matched = entries.filter((name) => regex.test(name)).sort();
  if (matched.length === 0)
    return null;
  return matched.map((name) => dir === "." ? name : import_node_path16.default.join(dir, name));
}
function globToRegex2(pattern) {
  let out = "^";
  for (const ch of pattern) {
    if (ch === "*")
      out += "[^/]*";
    else if (ch === "?")
      out += "[^/]";
    else if (ch === "[")
      out += "[";
    else if ("\\^$.|+(){}".includes(ch))
      out += "\\" + ch;
    else
      out += ch;
  }
  return new RegExp(out + "$");
}
function expandWord(word, ctx) {
  const anyQuoted = word.parts.some((part) => part.quoted);
  let text = "";
  for (const [index, part] of word.parts.entries()) {
    let value = part.text;
    if (part.expand)
      value = substituteVariables(value, ctx);
    if (index === 0 && !part.quoted)
      value = expandTilde(value, ctx);
    text += value;
  }
  if (anyQuoted)
    return [text];
  if (text === "")
    return [];
  const fields = text.split(/[ \t]+/).filter((field) => field !== "");
  const out = [];
  for (const field of fields) {
    if (ctx.noGlob || anyQuoted) {
      out.push(field);
      continue;
    }
    const hits = glob(field, ctx);
    if (hits)
      out.push(...hits);
    else
      out.push(field);
  }
  return out;
}
function expandWords(words, ctx) {
  const argv = [];
  for (const word of words)
    argv.push(...expandWord(word, ctx));
  return argv;
}

// packages/shell-js/dist/exec.js
var import_node_child_process7 = require("node:child_process");
var import_node_fs16 = __toESM(require("node:fs"), 1);
var import_node_path18 = __toESM(require("node:path"), 1);

// packages/shell-js/dist/builtins.js
var import_node_fs15 = __toESM(require("node:fs"), 1);
var import_node_path17 = __toESM(require("node:path"), 1);
var RESET = "\x1B[0m";
var DIM = "\x1B[2m";
var BOLD = "\x1B[1m";
var CYAN = "\x1B[36m";
var YELLOW = "\x1B[33m";
var RED = "\x1B[31m";
function ok(out = "") {
  return { code: 0, stdout: out, stderr: "" };
}
function fail(message, code = 1) {
  return { code, stdout: "", stderr: message };
}
function resolvePath2(cwd, rootDir, raw) {
  const target = import_node_path17.default.resolve(cwd, raw);
  const root = import_node_path17.default.resolve(rootDir);
  if (target !== root && !target.startsWith(root + import_node_path17.default.sep)) {
    return { ok: false, reason: "\u8DEF\u5F84\u8D8A\u754C\uFF1A\u53EA\u80FD\u8BBF\u95EE\u5DE5\u4F5C\u533A\u5185\u7684\u6587\u4EF6\uFF08" + raw + "\uFF09" };
  }
  return { ok: true, abs: target };
}
function shortPath(rootDir, cwd) {
  const root = import_node_path17.default.resolve(rootDir);
  const abs = import_node_path17.default.resolve(cwd);
  if (abs === root)
    return "~";
  if (abs.startsWith(root + import_node_path17.default.sep))
    return "~/" + import_node_path17.default.relative(root, abs).split(import_node_path17.default.sep).join("/");
  return abs;
}
function humanSize(bytes) {
  if (bytes < 1024)
    return bytes + "B";
  if (bytes < 1024 * 1024)
    return (bytes / 1024).toFixed(1) + "K";
  return (bytes / 1024 / 1024).toFixed(1) + "M";
}
function splitFlags(args) {
  const flags = /* @__PURE__ */ new Set();
  const rest = [];
  for (const arg of args) {
    if (arg.startsWith("-") && arg.length > 1 && !/^\d+$/.test(arg.slice(1))) {
      for (const ch of arg.slice(1))
        flags.add(ch);
    } else {
      rest.push(arg);
    }
  }
  return { flags, rest };
}
function builtinCd(ctx, args) {
  const target = args[0] ?? ctx.env.HOME ?? ctx.rootDir;
  const fromEnv = target === "-" ? ctx.env.OLDPWD ?? ctx.cwd : ctx.cwd === "" ? ctx.rootDir : null;
  const raw = fromEnv !== null ? fromEnv : target;
  const resolved = resolvePath2(ctx.cwd, ctx.rootDir, raw);
  if (!resolved.ok)
    return fail("cd: " + resolved.reason);
  try {
    const stat2 = import_node_fs15.default.statSync(resolved.abs);
    if (!stat2.isDirectory())
      return fail("cd: \u4E0D\u662F\u76EE\u5F55\uFF1A" + raw);
  } catch {
    return fail("cd: \u76EE\u5F55\u4E0D\u5B58\u5728\uFF1A" + raw);
  }
  const previous = ctx.cwd;
  ctx.setCwd(resolved.abs);
  ctx.env.OLDPWD = previous;
  const out = target === "-" ? shortPath(ctx.rootDir, resolved.abs) + "\n" : "";
  return { code: 0, stdout: out, stderr: "", stateChanged: true };
}
function builtinPwd(ctx) {
  return ok(ctx.cwd + "\n");
}
function builtinLs(ctx, args) {
  const { flags, rest } = splitFlags(args);
  const showAll = flags.has("a") || flags.has("A");
  const long = flags.has("l");
  const targets = rest.length > 0 ? rest : ["."];
  const chunks = [];
  let exitCode = 0;
  for (const target of targets) {
    const resolved = resolvePath2(ctx.cwd, ctx.rootDir, target);
    if (!resolved.ok) {
      chunks.push(RED + "ls: " + resolved.reason + RESET);
      exitCode = 1;
      continue;
    }
    let entries;
    try {
      entries = import_node_fs15.default.readdirSync(resolved.abs, { withFileTypes: true });
    } catch (error) {
      chunks.push(RED + "ls: " + (error instanceof Error ? error.message : String(error)) + RESET);
      exitCode = 1;
      continue;
    }
    const rows = entries.filter((entry) => showAll || !entry.name.startsWith(".")).sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory())
        return a.isDirectory() ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    if (long) {
      for (const entry of rows) {
        const full = import_node_path17.default.join(resolved.abs, entry.name);
        let size = 0;
        let stamp = "";
        try {
          const stat2 = import_node_fs15.default.statSync(full);
          size = stat2.size;
          stamp = stat2.mtime.toISOString().slice(5, 16).replace("T", " ");
        } catch {
        }
        const kind = entry.isDirectory() ? "d" : "-";
        chunks.push((entry.isDirectory() ? CYAN : "") + kind + " " + humanSize(size).padStart(6) + " " + (stamp || "".padEnd(11)) + " " + entry.name + (entry.isDirectory() ? "/" : "") + RESET);
      }
    } else {
      chunks.push(rows.map((entry) => entry.isDirectory() ? CYAN + BOLD + entry.name + "/" + RESET : entry.name).join("  "));
    }
  }
  return { code: exitCode, stdout: chunks.map((line) => line + "\n").join(""), stderr: "" };
}
function builtinCat(ctx, args) {
  if (args.length === 0)
    return ok(ctx.stdin);
  let out = "";
  let code = 0;
  for (const target of args) {
    const resolved = resolvePath2(ctx.cwd, ctx.rootDir, target);
    if (!resolved.ok) {
      out += RED + "cat: " + resolved.reason + RESET + "\n";
      code = 1;
      continue;
    }
    try {
      const buffer = import_node_fs15.default.readFileSync(resolved.abs);
      out += buffer.includes(0) ? DIM + "[\u4E8C\u8FDB\u5236\u6587\u4EF6 " + humanSize(buffer.length) + "]" + RESET + "\n" : buffer.toString("utf8");
    } catch (error) {
      out += RED + "cat: " + (error instanceof Error ? error.message : String(error)) + RESET + "\n";
      code = 1;
    }
  }
  return { code, stdout: out, stderr: "" };
}
function builtinEcho(ctx, args, interpret) {
  let noNewline = false;
  let index = 0;
  if (args[0] === "-n") {
    noNewline = true;
    index = 1;
  }
  const body = args.slice(index).join(" ");
  const text = interpret ? body.replace(/\\n/g, "\n").replace(/\\t/g, "	") : body;
  return ok(noNewline ? text : text + "\n");
}
function builtinPrintf(_ctx, args) {
  if (args.length === 0)
    return fail("printf: \u7F3A\u5C11\u683C\u5F0F\u4E32", 2);
  const format = args[0];
  const rest = args.slice(1);
  let cursor = 0;
  const out = format.replace(/%([sdi%])/g, (_match, kind) => {
    if (kind === "%")
      return "%";
    const value = rest[cursor] ?? "";
    cursor += 1;
    if (kind === "d")
      return String(Number.parseInt(value, 10) || 0);
    return value;
  });
  return ok(out.replace(/\\n/g, "\n").replace(/\\t/g, "	"));
}
function builtinMkdir(ctx, args) {
  const { flags, rest } = splitFlags(args);
  if (rest.length === 0)
    return fail("mkdir: \u7F3A\u5C11\u76EE\u5F55\u540D", 1);
  for (const target of rest) {
    const resolved = resolvePath2(ctx.cwd, ctx.rootDir, target);
    if (!resolved.ok)
      return fail("mkdir: " + resolved.reason);
    try {
      import_node_fs15.default.mkdirSync(resolved.abs, { recursive: flags.has("p") });
    } catch (error) {
      return fail("mkdir: " + (error instanceof Error ? error.message : String(error)));
    }
  }
  return ok();
}
function builtinTouch(ctx, args) {
  if (args.length === 0)
    return fail("touch: \u7F3A\u5C11\u6587\u4EF6\u540D", 1);
  for (const target of args) {
    const resolved = resolvePath2(ctx.cwd, ctx.rootDir, target);
    if (!resolved.ok)
      return fail("touch: " + resolved.reason);
    try {
      const stamp = /* @__PURE__ */ new Date();
      if (import_node_fs15.default.existsSync(resolved.abs))
        import_node_fs15.default.utimesSync(resolved.abs, stamp, stamp);
      else
        import_node_fs15.default.writeFileSync(resolved.abs, "");
    } catch (error) {
      return fail("touch: " + (error instanceof Error ? error.message : String(error)));
    }
  }
  return ok();
}
function removeRecursive(target) {
  const stat2 = import_node_fs15.default.lstatSync(target);
  if (stat2.isDirectory())
    import_node_fs15.default.rmSync(target, { recursive: true, force: true });
  else
    import_node_fs15.default.rmSync(target, { force: true });
}
function builtinRm(ctx, args) {
  const { flags, rest } = splitFlags(args);
  if (rest.length === 0)
    return fail("rm: \u7F3A\u5C11\u76EE\u6807", 1);
  for (const target of rest) {
    const resolved = resolvePath2(ctx.cwd, ctx.rootDir, target);
    if (!resolved.ok)
      return fail("rm: " + resolved.reason);
    if (!import_node_fs15.default.existsSync(resolved.abs)) {
      if (flags.has("f"))
        continue;
      return fail("rm: \u4E0D\u5B58\u5728\uFF1A" + target);
    }
    try {
      const stat2 = import_node_fs15.default.statSync(resolved.abs);
      if (stat2.isDirectory() && !flags.has("r") && !flags.has("R")) {
        return fail("rm: \u662F\u76EE\u5F55\uFF0C\u9700\u8981 -r\uFF1A" + target);
      }
      removeRecursive(resolved.abs);
    } catch (error) {
      return fail("rm: " + (error instanceof Error ? error.message : String(error)));
    }
  }
  return ok();
}
function builtinCpMv(ctx, args, move) {
  const name = move ? "mv" : "cp";
  const { flags, rest } = splitFlags(args);
  if (rest.length < 2)
    return fail(name + ": \u9700\u8981\u6E90\u548C\u76EE\u6807", 1);
  const destRaw = rest[rest.length - 1];
  const sources = rest.slice(0, -1);
  const destResolved = resolvePath2(ctx.cwd, ctx.rootDir, destRaw);
  if (!destResolved.ok)
    return fail(name + ": " + destResolved.reason);
  let destIsDir = false;
  try {
    destIsDir = import_node_fs15.default.statSync(destResolved.abs).isDirectory();
  } catch {
    destIsDir = false;
  }
  if (sources.length > 1 && !destIsDir)
    return fail(name + ": \u591A\u4E2A\u6E90\u65F6\u76EE\u6807\u5FC5\u987B\u662F\u76EE\u5F55", 1);
  for (const source of sources) {
    const resolved = resolvePath2(ctx.cwd, ctx.rootDir, source);
    if (!resolved.ok)
      return fail(name + ": " + resolved.reason);
    const finalTarget = destIsDir ? import_node_path17.default.join(destResolved.abs, import_node_path17.default.basename(resolved.abs)) : destResolved.abs;
    try {
      if (move)
        import_node_fs15.default.renameSync(resolved.abs, finalTarget);
      else
        import_node_fs15.default.cpSync(resolved.abs, finalTarget, { recursive: flags.has("r") || flags.has("R"), force: flags.has("f") });
    } catch (error) {
      return fail(name + ": " + (error instanceof Error ? error.message : String(error)));
    }
  }
  return ok();
}
function readHeadTail(ctx, args, head) {
  let count = 10;
  const files = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "-n") {
      const value = Number.parseInt(args[index + 1] ?? "10", 10);
      if (Number.isFinite(value))
        count = Math.max(0, value);
      index += 1;
      continue;
    }
    if (/^-\d+$/.test(arg)) {
      count = Math.abs(Number.parseInt(arg, 10));
      continue;
    }
    files.push(arg);
  }
  let source;
  if (files.length === 0)
    source = ctx.stdin;
  else {
    const resolved = resolvePath2(ctx.cwd, ctx.rootDir, files[0]);
    if (!resolved.ok)
      return fail("head/tail: " + resolved.reason);
    try {
      source = import_node_fs15.default.readFileSync(resolved.abs, "utf8");
    } catch (error) {
      return fail("head/tail: " + (error instanceof Error ? error.message : String(error)));
    }
  }
  const lines = source.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "")
    lines.pop();
  const selected = head ? lines.slice(0, count) : lines.slice(Math.max(0, lines.length - count));
  return ok(selected.join("\n") + (selected.length > 0 ? "\n" : ""));
}
function builtinWc(ctx, args) {
  const { flags, rest } = splitFlags(args);
  let source = ctx.stdin;
  let label = "";
  if (rest.length > 0) {
    const resolved = resolvePath2(ctx.cwd, ctx.rootDir, rest[0]);
    if (!resolved.ok)
      return fail("wc: " + resolved.reason);
    try {
      source = import_node_fs15.default.readFileSync(resolved.abs, "utf8");
      label = " " + rest[0];
    } catch (error) {
      return fail("wc: " + (error instanceof Error ? error.message : String(error)));
    }
  }
  const lines = source === "" ? 0 : source.split("\n").length - (source.endsWith("\n") ? 1 : 0);
  const words = source.split(/\s+/).filter(Boolean).length;
  const parts = [];
  if (flags.has("l") || flags.size === 0)
    parts.push(String(lines));
  if (flags.has("w") || flags.size === 0)
    parts.push(String(words));
  if (flags.has("c"))
    parts.push(String(Buffer.byteLength(source, "utf8")));
  return ok(parts.join(" ") + label + "\n");
}
function builtinGrep(ctx, args) {
  const { flags, rest } = splitFlags(args);
  if (rest.length === 0)
    return fail("grep: \u9700\u8981\u6A21\u5F0F", 2);
  const pattern = rest[0];
  const targets = rest.slice(1);
  let regex;
  try {
    regex = new RegExp(pattern, flags.has("i") ? "i" : "");
  } catch {
    regex = new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), flags.has("i") ? "i" : "");
  }
  const invert = flags.has("v");
  let out = "";
  let matched = 0;
  const scan = (text, label) => {
    const lines = text.split("\n");
    for (const [index, line] of lines.entries()) {
      if (line === "" && index === lines.length - 1)
        continue;
      const hit2 = regex.test(line);
      if (hit2 === invert)
        continue;
      matched += 1;
      out += (targets.length > 1 ? label + ":" : "") + (flags.has("n") ? index + 1 + ":" : "") + line + "\n";
      if (flags.has("c")) {
        out = "";
      }
    }
  };
  if (targets.length === 0)
    scan(ctx.stdin, "(stdin)");
  else {
    for (const target of targets) {
      const resolved = resolvePath2(ctx.cwd, ctx.rootDir, target);
      if (!resolved.ok)
        return fail("grep: " + resolved.reason);
      try {
        scan(import_node_fs15.default.readFileSync(resolved.abs, "utf8"), target);
      } catch (error) {
        return fail("grep: " + (error instanceof Error ? error.message : String(error)));
      }
    }
  }
  if (flags.has("c"))
    return ok(String(matched) + "\n");
  return { code: matched > 0 ? 0 : 1, stdout: out, stderr: "" };
}
function builtinEnv(ctx) {
  return ok(Object.entries(ctx.env).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => key + "=" + value).join("\n") + "\n");
}
function builtinExport(ctx, args) {
  if (args.length === 0)
    return builtinEnv(ctx);
  for (const arg of args) {
    const eq = arg.indexOf("=");
    if (eq < 0)
      continue;
    const name = arg.slice(0, eq);
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name))
      return fail("export: \u53D8\u91CF\u540D\u4E0D\u5408\u6CD5\uFF1A" + name);
    ctx.env[name] = arg.slice(eq + 1);
  }
  return { code: 0, stdout: "", stderr: "", stateChanged: true };
}
function builtinWhich(ctx, args) {
  let out = "";
  let code = 0;
  for (const name of args) {
    const hit2 = BUILTIN_NAMES.has(name);
    if (hit2) {
      out += name + ": shell builtin\n";
      continue;
    }
    const exts = process.platform === "win32" ? (ctx.env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";") : [""];
    let found = "";
    for (const dir of (ctx.env.PATH ?? "").split(import_node_path17.default.delimiter)) {
      if (!dir)
        continue;
      for (const ext of exts) {
        const candidate = import_node_path17.default.join(dir, name + ext);
        try {
          if (import_node_fs15.default.statSync(candidate).isFile()) {
            found = candidate;
            break;
          }
        } catch {
        }
      }
      if (found)
        break;
    }
    if (found)
      out += found + "\n";
    else {
      out += RED + name + ": \u672A\u627E\u5230" + RESET + "\n";
      code = 127;
    }
  }
  return { code, stdout: out, stderr: "" };
}
function builtinHistory(ctx) {
  if (ctx.history.length === 0)
    return ok("");
  return ok(ctx.history.map((line, index) => String(index + 1).padStart(4) + "  " + line).join("\n") + "\n");
}
function builtinHelp() {
  const groups = [
    ["\u6587\u4EF6", "ls cat head tail wc grep cp mv rm mkdir touch"],
    ["\u76EE\u5F55/\u73AF\u5883", "cd pwd env export unset which"],
    ["\u8F93\u51FA", "echo printf"],
    ["\u4F1A\u8BDD", "history clear help exit"],
    ["\u5176\u5B83", "true false test"]
  ];
  return ok(BOLD + "Loopsoar \u5185\u5EFA shell" + RESET + "\uFF08\u4E0D\u4F9D\u8D56\u5916\u90E8\u4E8C\u8FDB\u5236\uFF09\n" + groups.map(([title, list]) => "  " + YELLOW + title.padEnd(10) + RESET + list).join("\n") + "\n\n\u4E0D\u662F\u5185\u5EFA\u7684\u547D\u4EE4\u4F1A\u900F\u4F20\u7ED9\u7CFB\u7EDF\u7684 sh/bash\uFF1B\u90FD\u6CA1\u6709\u65F6\u76F4\u63A5\u62A5\u9519\uFF0C\u4E0D\u4F1A\u5047\u88C5\u6267\u884C\u3002\n");
}
function builtinTest(args) {
  const value = (token) => token ?? "";
  if (args.length === 0)
    return { code: 1, stdout: "", stderr: "" };
  if (args.length === 1)
    return { code: value(args[0]) === "" ? 1 : 0, stdout: "", stderr: "" };
  const [left, op, right] = args;
  const num = (raw) => Number.parseInt(raw, 10) || 0;
  let result;
  switch (op) {
    case "=":
    case "==":
      result = value(left) === value(right);
      break;
    case "!=":
      result = value(left) !== value(right);
      break;
    case "-eq":
      result = num(value(left)) === num(value(right));
      break;
    case "-ne":
      result = num(value(left)) !== num(value(right));
      break;
    case "-lt":
      result = num(value(left)) < num(value(right));
      break;
    case "-gt":
      result = num(value(left)) > num(value(right));
      break;
    default:
      result = false;
  }
  return { code: result ? 0 : 1, stdout: "", stderr: "" };
}
var BUILTINS = [
  { name: "cd", summary: "\u5207\u6362\u76EE\u5F55\uFF08\u53EA\u5728\u5DE5\u4F5C\u533A\u5185\uFF09", run: (ctx, args) => builtinCd(ctx, args) },
  { name: "pwd", summary: "\u6253\u5370\u5F53\u524D\u76EE\u5F55", run: (ctx) => builtinPwd(ctx) },
  { name: "ls", summary: "\u5217\u76EE\u5F55\uFF08-l -a\uFF09", run: (ctx, args) => builtinLs(ctx, args) },
  { name: "cat", summary: "\u6253\u5370\u6587\u4EF6\u5185\u5BB9", run: (ctx, args) => builtinCat(ctx, args) },
  { name: "head", summary: "\u53D6\u524D N \u884C\uFF08-n\uFF09", run: (ctx, args) => readHeadTail(ctx, args, true) },
  { name: "tail", summary: "\u53D6\u540E N \u884C\uFF08-n\uFF09", run: (ctx, args) => readHeadTail(ctx, args, false) },
  { name: "wc", summary: "\u7EDF\u8BA1\u884C/\u8BCD/\u5B57\u8282\uFF08-l -w -c\uFF09", run: (ctx, args) => builtinWc(ctx, args) },
  { name: "grep", summary: "\u6309\u6B63\u5219\u8FC7\u6EE4\uFF08-i -v -n -c\uFF09", run: (ctx, args) => builtinGrep(ctx, args) },
  { name: "mkdir", summary: "\u5EFA\u76EE\u5F55\uFF08-p\uFF09", run: (ctx, args) => builtinMkdir(ctx, args) },
  { name: "touch", summary: "\u5EFA\u7A7A\u6587\u4EF6/\u66F4\u65B0\u65F6\u95F4", run: (ctx, args) => builtinTouch(ctx, args) },
  { name: "rm", summary: "\u5220\u9664\uFF08-r -f\uFF09", run: (ctx, args) => builtinRm(ctx, args) },
  { name: "cp", summary: "\u590D\u5236\uFF08-r\uFF09", run: (ctx, args) => builtinCpMv(ctx, args, false) },
  { name: "mv", summary: "\u79FB\u52A8/\u6539\u540D", run: (ctx, args) => builtinCpMv(ctx, args, true) },
  { name: "echo", summary: "\u8F93\u51FA\uFF08-n\uFF09", run: (ctx, args) => builtinEcho(ctx, args, false) },
  { name: "printf", summary: "\u6309\u683C\u5F0F\u8F93\u51FA\uFF08%s %d\uFF09", run: (ctx, args) => builtinPrintf(ctx, args) },
  { name: "env", summary: "\u6253\u5370\u73AF\u5883\u53D8\u91CF", run: (ctx) => builtinEnv(ctx) },
  { name: "export", summary: "\u8BBE\u7F6E\u73AF\u5883\u53D8\u91CF", run: (ctx, args) => builtinExport(ctx, args) },
  { name: "unset", summary: "\u5220\u9664\u73AF\u5883\u53D8\u91CF", run: (ctx, args) => {
    for (const name of args)
      delete ctx.env[name];
    return { code: 0, stdout: "", stderr: "", stateChanged: true };
  } },
  { name: "which", summary: "\u67E5\u547D\u4EE4\u4F4D\u7F6E\uFF08\u542B\u5185\u5EFA\uFF09", run: (ctx, args) => builtinWhich(ctx, args) },
  { name: "type", summary: "\u540C which", run: (ctx, args) => builtinWhich(ctx, args) },
  { name: "history", summary: "\u547D\u4EE4\u5386\u53F2", run: (ctx) => builtinHistory(ctx) },
  { name: "clear", summary: "\u6E05\u5C4F", run: () => ok("\x1B[2J\x1B[H") },
  { name: "help", summary: "\u5185\u5EFA\u547D\u4EE4\u6E05\u5355", run: () => builtinHelp() },
  { name: "exit", summary: "\u9000\u51FA shell", run: (ctx, args) => {
    const code = Number.parseInt(args[0] ?? "0", 10);
    ctx.exit(Number.isFinite(code) ? code : 0);
    return { code: Number.isFinite(code) ? code : 0, stdout: "", stderr: "", stateChanged: true };
  } },
  { name: "true", summary: "\u6052\u771F", run: () => ({ code: 0, stdout: "", stderr: "" }) },
  { name: "false", summary: "\u6052\u5047", run: () => ({ code: 1, stdout: "", stderr: "" }) },
  { name: "test", summary: "\u6761\u4EF6\u5224\u65AD", run: (_ctx, args) => builtinTest(args) },
  { name: "[", summary: "test \u7684\u522B\u540D", run: (_ctx, args) => builtinTest(args.filter((arg) => arg !== "]")) }
];
var BUILTIN_NAMES = new Set(BUILTINS.map((item) => item.name));
var BUILTIN_MAP = new Map(BUILTINS.map((item) => [item.name, item]));

// packages/shell-js/dist/exec.js
var MAX_CAPTURE_BYTES = 4 * 1024 * 1024;
function resolveCommand(name, env, cwd) {
  if (name.includes("/") || name.includes("\\")) {
    const abs = import_node_path18.default.resolve(cwd, name);
    try {
      import_node_fs16.default.accessSync(abs, import_node_fs16.default.constants.X_OK);
      return abs;
    } catch {
      return null;
    }
  }
  const pathValue = env.PATH ?? env.Path ?? "";
  const exts = process.platform === "win32" ? (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean) : [""];
  for (const dir of pathValue.split(import_node_path18.default.delimiter)) {
    if (!dir)
      continue;
    for (const ext of exts) {
      const candidate = import_node_path18.default.join(dir, name + ext);
      try {
        const stat2 = import_node_fs16.default.statSync(candidate);
        if (!stat2.isFile())
          continue;
        if (process.platform === "win32" || (stat2.mode & 73) !== 0)
          return candidate;
      } catch {
      }
    }
  }
  return null;
}
function expandContextOf(ctx, noGlob = false) {
  return {
    env: ctx.env,
    home: ctx.env.HOME ?? ctx.rootDir,
    cwd: ctx.cwd,
    ...noGlob ? { noGlob } : {},
    runSubshell: (line) => ctx.runSubshell(line),
    lastCode: ctx.lastCode
  };
}
var DEVICE_SINKS = /* @__PURE__ */ new Set(["/dev/null", "NUL", "nul"]);
function collectRedirects(command, ctx) {
  const targets = {};
  for (const redirect of command.redirects) {
    const expanded = expandWords([redirect.target], expandContextOf(ctx, true));
    const file = expanded[0];
    if (!file)
      continue;
    if (DEVICE_SINKS.has(file)) {
      if (redirect.op === "<")
        targets.stdinFile = file;
      else {
        targets.stdoutFile = file;
        targets.stdoutAppend = true;
        if (redirect.op === "&>" || redirect.op === "2>" || redirect.op === "2>>") {
          targets.stderrFile = file;
          targets.stderrAppend = true;
        }
      }
      continue;
    }
    const resolved = resolvePath2(ctx.cwd, ctx.rootDir, file);
    if (!resolved.ok)
      throw new Error(resolved.reason);
    switch (redirect.op) {
      case ">":
        targets.stdoutFile = resolved.abs;
        targets.stdoutAppend = false;
        break;
      case ">>":
        targets.stdoutFile = resolved.abs;
        targets.stdoutAppend = true;
        break;
      case "2>":
        targets.stderrFile = resolved.abs;
        targets.stderrAppend = false;
        break;
      case "2>>":
        targets.stderrFile = resolved.abs;
        targets.stderrAppend = true;
        break;
      case "&>":
        targets.stdoutFile = resolved.abs;
        targets.stdoutAppend = false;
        targets.stderrFile = resolved.abs;
        targets.stderrAppend = false;
        break;
      case "<":
        targets.stdinFile = resolved.abs;
        break;
    }
  }
  return targets;
}
function writeFile2(target, data, append) {
  if (DEVICE_SINKS.has(target))
    return;
  if (append)
    import_node_fs16.default.appendFileSync(target, data, "utf8");
  else
    import_node_fs16.default.writeFileSync(target, data, "utf8");
}
async function runSimpleCommand(command, ctx, stdin) {
  const argv = expandWords(command.words, expandContextOf(ctx));
  if (argv.length === 0)
    return { code: 0, stdout: "", stderr: "" };
  const targets = collectRedirects(command, ctx);
  const inputText = targets.stdinFile ? safeRead(targets.stdinFile) : stdin;
  const name = argv[0];
  const args = argv.slice(1);
  let result;
  const builtin = BUILTIN_MAP.get(name);
  if (builtin) {
    result = await runBuiltin(builtin, name, args, ctx, inputText);
    if (result.stderr.length > 0 && !result.stderr.endsWith(String.fromCharCode(10))) {
      result.stderr += String.fromCharCode(10);
    }
  } else {
    result = await runExternal(name, args, ctx, inputText);
  }
  if (targets.stdoutFile && result.stdout.length > 0)
    writeFile2(targets.stdoutFile, result.stdout, targets.stdoutAppend === true);
  if (targets.stderrFile && result.stderr.length > 0)
    writeFile2(targets.stderrFile, result.stderr, targets.stderrAppend === true);
  return {
    code: result.code,
    stdout: targets.stdoutFile ? "" : result.stdout,
    stderr: targets.stderrFile ? "" : result.stderr
  };
}
function safeRead(file) {
  try {
    return import_node_fs16.default.readFileSync(file, "utf8");
  } catch {
    return "";
  }
}
async function runBuiltin(builtin, name, args, ctx, stdin) {
  let out = "";
  let err = "";
  const builtinContext = {
    cwd: ctx.cwd,
    env: ctx.env,
    rootDir: ctx.rootDir,
    stdin,
    out: (text) => {
      out += text;
    },
    err: (text) => {
      err += text;
    },
    history: ctx.history,
    setCwd: (next) => {
      ctx.setCwd(next);
    },
    exit: (code) => {
      ctx.requestExit(code);
    }
  };
  try {
    const result = await builtin.run(builtinContext, args);
    return {
      code: result.code,
      stdout: result.stdout.length > 0 ? result.stdout : out,
      stderr: result.stderr.length > 0 ? result.stderr : err
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { code: 1, stdout: out, stderr: name + ": " + message + "\n" };
  }
}
async function runExternal(name, args, ctx, stdin) {
  const resolved = resolveCommand(name, { ...ctx.baseEnv, PATH: ctx.env.PATH ?? ctx.baseEnv.PATH }, ctx.cwd);
  if (!resolved) {
    return { code: 127, stdout: "", stderr: name + ": command not found\n" };
  }
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let child;
    try {
      child = (0, import_node_child_process7.spawn)(resolved, args, {
        cwd: ctx.cwd,
        env: { ...ctx.baseEnv, ...ctx.env },
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        // shell:false 是刻意的：参数原样传给目标程序，不会被二次解释
        shell: false
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      resolve({ code: 126, stdout: "", stderr: name + ": " + message + "\n" });
      return;
    }
    const onAbort = () => {
      try {
        if (process.platform === "win32" && typeof child.pid === "number") {
          (0, import_node_child_process7.spawn)("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
        } else {
          child.kill("SIGKILL");
        }
      } catch {
      }
    };
    ctx.signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout?.on("data", (chunk) => {
      const text = chunk.toString("utf8");
      if (stdout.length < MAX_CAPTURE_BYTES)
        stdout += text;
      ctx.out(text);
    });
    child.stderr?.on("data", (chunk) => {
      const text = chunk.toString("utf8");
      if (stderr.length < MAX_CAPTURE_BYTES)
        stderr += text;
      ctx.err(text);
    });
    child.on("error", (error) => {
      ctx.signal?.removeEventListener("abort", onAbort);
      resolve({ code: 126, stdout, stderr: stderr + name + ": " + error.message + "\n" });
    });
    child.on("close", (code, signal) => {
      ctx.signal?.removeEventListener("abort", onAbort);
      const exitCode = typeof code === "number" ? code : signal ? 128 + (signalNumber(signal) ?? 0) : 0;
      resolve({ code: exitCode, stdout, stderr });
    });
    if (stdin.length > 0) {
      child.stdin?.write(stdin);
    }
    child.stdin?.end();
  });
}
function signalNumber(signal) {
  const table = { SIGINT: 2, SIGTERM: 15, SIGKILL: 9, SIGHUP: 1, SIGQUIT: 3 };
  return table[signal];
}
async function runPipeline(pipeline, ctx) {
  if (pipeline.background) {
    const job = {
      id: ctx.jobs.length + 1,
      command: pipeline.commands.map((command) => command.words.map((word) => word.raw).join(" ")).join(" | "),
      startedAt: Date.now(),
      done: false,
      code: null
    };
    ctx.jobs.push(job);
    void (async () => {
      let stdin2 = "";
      for (const command of pipeline.commands) {
        const result = await runSimpleCommand(command, ctx, stdin2);
        stdin2 = result.stdout;
        job.code = result.code;
      }
      job.done = true;
    })();
    return { code: 0, stdout: "", stderr: "" };
  }
  let stdin = "";
  let last = { code: 0, stdout: "", stderr: "" };
  for (const command of pipeline.commands) {
    last = await runSimpleCommand(command, { ...ctx, signal: ctx.signal }, stdin);
    stdin = last.stdout;
    if (ctx.signal?.aborted)
      break;
  }
  if (last.stdout.length > 0)
    ctx.out(last.stdout);
  return last;
}
async function runList(list, ctx) {
  let last = { code: 0, stdout: "", stderr: "" };
  for (const andOr of list.items) {
    if (ctx.signal?.aborted)
      return { code: 130, stdout: "", stderr: "" };
    last = await runPipeline(andOr.first, ctx);
    ctx.lastCode = last.code;
    if (last.stderr.length > 0)
      ctx.err(last.stderr);
    for (const next of andOr.rest) {
      const shouldRun = next.op === "&&" ? last.code === 0 : last.code !== 0;
      if (!shouldRun)
        continue;
      last = await runPipeline(next.pipeline, ctx);
      ctx.lastCode = last.code;
      if (last.stderr.length > 0)
        ctx.err(last.stderr);
    }
    if (ctx.signal?.aborted)
      break;
  }
  return last;
}

// packages/shell-js/dist/prepass.js
var BACKTICK2 = String.fromCharCode(96);
function matchParen2(text, from) {
  let depth = 1;
  let quote = null;
  for (let index = from; index < text.length; index += 1) {
    const ch = text[index];
    if (quote) {
      if (ch === "\\" && quote === '"') {
        index += 1;
        continue;
      }
      if (ch === quote)
        quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === "(")
      depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0)
        return index;
    }
  }
  return -1;
}
function quoteResult(value) {
  if (value.length === 0)
    return "''";
  if (!/[\s'"\\$`*?[\]()<>|&;]/.test(value))
    return value;
  return "'" + value.split("'").join("'\\''") + "'";
}
async function expandCommandSubstitution(line, opts) {
  const maxDepth = opts.maxDepth ?? 8;
  let depth = 0;
  const walk = async (source) => {
    depth += 1;
    if (depth > maxDepth)
      throw new Error("\u547D\u4EE4\u66FF\u6362\u5D4C\u5957\u8FC7\u6DF1\uFF08\u4E0A\u9650 " + maxDepth + " \u5C42\uFF09");
    let out = "";
    let index = 0;
    let quote = null;
    while (index < source.length) {
      const ch = source[index];
      if (ch === "'" && quote === null) {
        const close = source.indexOf("'", index + 1);
        if (close < 0) {
          out += source.slice(index);
          break;
        }
        out += source.slice(index, close + 1);
        index = close + 1;
        continue;
      }
      if (ch === '"' && quote === null) {
        quote = '"';
        out += ch;
        index += 1;
        continue;
      }
      if (ch === '"' && quote === '"') {
        quote = null;
        out += ch;
        index += 1;
        continue;
      }
      if (ch === "\\" && index + 1 < source.length) {
        out += source.slice(index, index + 2);
        index += 2;
        continue;
      }
      if (ch === "$" && source[index + 1] === "(" && source[index + 2] !== "(") {
        const close = matchParen2(source, index + 2);
        if (close < 0) {
          out += ch;
          index += 1;
          continue;
        }
        const inner = source.slice(index + 2, close);
        const nested = await walk(inner);
        const captured = await opts.run(nested);
        out += quoteResult(captured.replace(/\n+$/, ""));
        index = close + 1;
        continue;
      }
      if (ch === BACKTICK2) {
        const close = source.indexOf(BACKTICK2, index + 1);
        if (close < 0) {
          out += ch;
          index += 1;
          continue;
        }
        const inner = source.slice(index + 1, close);
        const nested = await walk(inner);
        const captured = await opts.run(nested);
        out += quoteResult(captured.replace(/\n+$/, ""));
        index = close + 1;
        continue;
      }
      out += ch;
      index += 1;
    }
    depth -= 1;
    return out;
  };
  return walk(line);
}

// packages/shell-js/dist/session.js
var import_node_fs17 = __toESM(require("node:fs"), 1);
var import_node_path19 = __toESM(require("node:path"), 1);
var DEFAULT_ENV = {
  PS1: "",
  TERM: "xterm-256color",
  LANG: "C.UTF-8",
  LC_ALL: "C.UTF-8"
};
var MAX_HISTORY = 500;
var ShellSession = class {
  cwdValue;
  envValue;
  rootDir;
  onOutput;
  historyStore;
  historyLines;
  maxPendingLines;
  pending = [];
  exitCode = 0;
  exitRequested = false;
  abortController = null;
  jobs = [];
  lastBgPid = 0;
  constructor(opts) {
    this.rootDir = import_node_path19.default.resolve(opts.rootDir);
    this.cwdValue = opts.cwd ? import_node_path19.default.resolve(opts.cwd) : this.rootDir;
    if (this.cwdValue !== this.rootDir && !this.cwdValue.startsWith(this.rootDir + import_node_path19.default.sep)) {
      this.cwdValue = this.rootDir;
    }
    this.envValue = { ...DEFAULT_ENV, ...opts.env ?? {} };
    this.envValue.PWD = this.cwdValue;
    this.onOutput = opts.onOutput ?? (() => {
    });
    this.historyStore = opts.historyStore;
    this.historyLines = opts.historyStore?.load() ?? [];
    this.maxPendingLines = opts.maxPendingLines ?? 64;
  }
  get cwd() {
    return this.cwdValue;
  }
  get env() {
    return { ...this.envValue };
  }
  get history() {
    return [...this.historyLines];
  }
  /** 提示符文本（ANSI 着色由宿主决定，这里只出纯文本）。 */
  prompt() {
    return this.shortenPath(this.cwdValue) + " $ ";
  }
  shortenPath(cwd) {
    const normalized = cwd.replace(/\\/g, "/");
    const root = this.rootDir.replace(/\\/g, "/");
    if (normalized === root)
      return "~";
    if (normalized.startsWith(root + "/"))
      return "~/" + normalized.slice(root.length + 1);
    return normalized;
  }
  /**
   * 喂一行输入。
   *
   * 关键语义：语法错误（引号没闭合）不能抛给调用方——用户正在敲，还没写完。
   * 所以这里返回 done:false 让宿主继续等；只有真正解析成功的行才执行。
   */
  async feed(line) {
    if (this.exitRequested)
      return { done: true, output: "", code: this.exitCode, exit: true };
    this.pending.push(line);
    const source = this.pending.join("\n");
    let ast;
    try {
      ast = parse(source);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/没有闭合|缺少目标/.test(message) && this.pending.length < this.maxPendingLines) {
        return { done: false, output: "", code: null };
      }
      this.pending = [];
      const text = "loopsoar: " + message + "\n";
      this.onOutput(text);
      return { done: true, output: text, code: 2 };
    }
    this.pending = [];
    if (!ast)
      return { done: true, output: "", code: 0 };
    let captured = "";
    let effective = source;
    try {
      effective = await expandCommandSubstitution(source, {
        run: async (inner) => {
          let output = "";
          await this.runSource(inner, (text) => {
            output += text;
          });
          return output;
        }
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const text = "loopsoar: " + message + "\n";
      this.onOutput(text);
      return { done: true, output: text, code: 2 };
    }
    let finalAst;
    try {
      finalAst = effective === source ? ast : parse(effective);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const text = "loopsoar: " + message + "\n";
      this.onOutput(text);
      return { done: true, output: text, code: 2 };
    }
    if (!finalAst)
      return { done: true, output: "", code: 0 };
    const trimmed = line.trim();
    if (trimmed.length > 0 && this.historyLines[this.historyLines.length - 1] !== trimmed) {
      this.historyLines.push(trimmed);
      while (this.historyLines.length > MAX_HISTORY)
        this.historyLines.shift();
      this.historyStore?.save(this.historyLines);
    }
    this.abortController = new AbortController();
    const code = await this.runSource(effective, (text) => {
      captured += text;
      this.onOutput(text);
    });
    this.abortController = null;
    return {
      done: true,
      output: captured,
      code,
      ...this.exitRequested ? { exit: true } : {}
    };
  }
  /** 执行一段源码并把输出交给 sink；返回退出码。命令替换也走这里（递归）。 */
  async runSource(source, sink) {
    const ast = parse(source);
    if (!ast)
      return 0;
    const ctx = this.execContext(sink);
    try {
      const result = await runList(ast, ctx);
      this.exitCode = result.code;
      return result.code;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      sink("loopsoar: " + message + "\n");
      this.exitCode = 1;
      return 1;
    }
  }
  execContext(sink) {
    const ctx = {
      cwd: this.cwdValue,
      env: this.envValue,
      rootDir: this.rootDir,
      history: this.historyLines,
      depth: 0,
      jobs: this.jobs,
      lastCode: this.exitCode,
      lastBgPid: this.lastBgPid,
      baseEnv: process.env,
      ...this.abortController ? { signal: this.abortController.signal } : {},
      setCwd: (next) => {
        this.cwdValue = next;
        this.envValue.PWD = next;
        ctx.cwd = next;
      },
      setEnv: (next) => {
        this.envValue = next;
        ctx.env = next;
      },
      requestExit: (code) => {
        this.exitRequested = true;
        this.exitCode = code;
      },
      // 命令替换由 prepass 在解析前处理；这里留一个安全兜底（同步返回空串）
      runSubshell: () => "",
      out: sink,
      err: sink
    };
    return ctx;
  }
  /** 中断当前命令（Ctrl-C）。 */
  interrupt() {
    this.abortController?.abort();
  }
  /** Tab 补全：命令名（内建 + PATH）与当前目录条目。 */
  complete(line, cursor) {
    const head = line.slice(0, cursor);
    const lastSpace = head.lastIndexOf(" ");
    const word = head.slice(lastSpace + 1);
    const isCommandPosition = lastSpace < 0;
    if (isCommandPosition) {
      const candidates = new Set(BUILTIN_NAMES);
      const pathValue = this.envValue.PATH ?? process.env.PATH ?? "";
      for (const dir of pathValue.split(import_node_path19.default.delimiter)) {
        if (!dir)
          continue;
        try {
          for (const entry of import_node_fs17.default.readdirSync(dir))
            candidates.add(entry);
        } catch {
        }
      }
      return [...candidates].filter((name) => name.startsWith(word)).sort().slice(0, 100);
    }
    const slash = word.lastIndexOf("/");
    const dirPart = slash >= 0 ? word.slice(0, slash + 1) : "";
    const prefix = slash >= 0 ? word.slice(slash + 1) : word;
    const base = import_node_path19.default.resolve(this.cwdValue, dirPart || ".");
    try {
      return import_node_fs17.default.readdirSync(base, { withFileTypes: true }).filter((entry) => entry.name.startsWith(prefix)).map((entry) => dirPart + entry.name + (entry.isDirectory() ? "/" : "")).sort().slice(0, 100);
    } catch {
      return [];
    }
  }
  /** 后台任务表（jobs 内建读它）。 */
  jobList() {
    return this.jobs.map((job) => ({ ...job }));
  }
  dispose() {
    this.abortController?.abort();
  }
};

// packages/mobile-host/src/shellHistory.ts
var import_node_fs18 = __toESM(require("node:fs"), 1);
var import_node_path20 = __toESM(require("node:path"), 1);
var MAX_LINES = 500;
function readHistoryFile(dataDir, name) {
  try {
    const raw = import_node_fs18.default.readFileSync(import_node_path20.default.join(dataDir, name), "utf8");
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((line) => typeof line === "string").slice(-MAX_LINES);
  } catch {
    return [];
  }
}
function writeHistoryFile(dataDir, name, lines) {
  try {
    import_node_fs18.default.mkdirSync(dataDir, { recursive: true });
    const file = import_node_path20.default.join(dataDir, name);
    const tmp = file + ".tmp";
    import_node_fs18.default.writeFileSync(tmp, JSON.stringify(lines.slice(-MAX_LINES)), "utf8");
    import_node_fs18.default.renameSync(tmp, file);
  } catch {
  }
}

// packages/mobile-host/src/shellTerminal.ts
var ANSI = {
  reset: "\x1B[0m",
  dim: "\x1B[38;2;138;128;113m",
  // --paper-dim
  paper: "\x1B[38;2;245;242;236m",
  // --paper
  ember: "\x1B[38;2;252;151;45m",
  // --ember
  danger: "\x1B[38;2;255;107;107m",
  clear: "\x1B[2J\x1B[H"
};
var HISTORY_LIMIT = 500;
var RING_BYTES = 96 * 1024;
var ShellTerminalManager = class {
  rootDir;
  createEngine;
  baseEnv;
  maxSessions;
  now;
  terminals = /* @__PURE__ */ new Map();
  listeners = /* @__PURE__ */ new Set();
  seq = 0;
  disposed = false;
  constructor(opts) {
    this.rootDir = opts.rootDir;
    this.createEngine = opts.createEngine;
    this.baseEnv = opts.env ?? {};
    this.maxSessions = opts.maxSessions ?? 8;
    this.now = opts.now ?? Date.now;
  }
  onEvent(listener) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  emit(event) {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
      }
    }
  }
  list() {
    return [...this.terminals.values()].map((record) => ({ ...record.info }));
  }
  listBySession(sessionId) {
    return this.list().filter((info) => info.sessionId === sessionId);
  }
  activeCount() {
    return [...this.terminals.values()].filter((record) => record.info.state === "ready").length;
  }
  /** 打开一条内置 shell：不再 spawn 任何进程，只是建一个会话对象。 */
  async start(opts) {
    if (this.disposed) throw Object.assign(new Error("\u7BA1\u7406\u5668\u5DF2\u91CA\u653E"), { code: "disposed" });
    if (typeof opts.sessionId !== "string" || opts.sessionId.length === 0) {
      throw Object.assign(new Error("sessionId \u4E0D\u80FD\u4E3A\u7A7A"), { code: "not_ready" });
    }
    if (this.activeCount() >= this.maxSessions) {
      throw Object.assign(new Error(`\u7EC8\u7AEF\u6570\u5DF2\u8FBE\u4E0A\u9650\uFF08${this.maxSessions}\uFF09`), { code: "limit" });
    }
    const cwd = opts.cwd && opts.cwd.length > 0 ? opts.cwd : this.rootDir;
    const terminalId = "term-" + ++this.seq;
    const info = {
      terminalId,
      sessionId: opts.sessionId,
      profile: "loopsoar",
      label: opts.label ?? "Loopsoar Shell",
      cwd,
      state: "starting",
      startedAt: this.now()
    };
    let buffer = "";
    const record = {
      info,
      engine: null,
      line: { buffer: "", cursor: 0, historyIndex: -1, scratch: "", running: false },
      history: [],
      ring: "",
      ringBytes: 0,
      lastActivity: info.startedAt,
      closing: false,
      abort: null
    };
    const engine = this.createEngine({
      cwd,
      env: { ...this.baseEnv, TERM: "xterm-256color", PS1: "" },
      onOutput: (text) => {
        record.lastActivity = this.now();
        this.pushData(record, text);
      }
    });
    record.engine = engine;
    void buffer;
    this.terminals.set(terminalId, record);
    info.state = "ready";
    this.emit({ type: "state", terminal: { ...info } });
    const banner = ANSI.dim + "Loopsoar Shell" + ANSI.reset + ANSI.dim + "\uFF08\u5185\u7F6E\uFF0C\u4E0D\u4F9D\u8D56\u7CFB\u7EDF bash\uFF09" + ANSI.reset + "\r\n" + ANSI.dim + "\u8F93\u5165 help \u67E5\u770B\u5185\u7F6E\u547D\u4EE4\uFF0Cexit \u9000\u51FA\u3002" + ANSI.reset + "\r\n";
    this.pushData(record, banner);
    this.pushData(record, this.renderPrompt(record));
    return { ...info };
  }
  renderPrompt(record) {
    const cwd = record.engine.cwd();
    const short = this.shortenPath(cwd);
    const code = record.line.running ? "" : "";
    void code;
    return ANSI.ember + short + ANSI.reset + " " + ANSI.dim + "$" + ANSI.reset + " ";
  }
  shortenPath(cwd) {
    const root = this.rootDir.replace(/\\/g, "/").replace(/\/+$/, "");
    const normalized = cwd.replace(/\\/g, "/").replace(/\/+$/, "");
    if (normalized === root) return "~";
    if (normalized.startsWith(root + "/")) return "~/" + normalized.slice(root.length + 1);
    return normalized;
  }
  pushData(record, input) {
    if (input.length === 0) return;
    const normalizedLf = input.split(String.fromCharCode(13)).join("");
    const text = normalizedLf.split(String.fromCharCode(10)).join(String.fromCharCode(13) + String.fromCharCode(10));
    record.ring += text;
    record.ringBytes += Buffer.byteLength(text, "utf8");
    while (record.ringBytes > RING_BYTES && record.ring.length > 0) {
      const cut = record.ring.indexOf("\n");
      if (cut < 0) break;
      const removed = record.ring.slice(0, cut + 1);
      record.ring = record.ring.slice(cut + 1);
      record.ringBytes -= Buffer.byteLength(removed, "utf8");
    }
    this.emit({ type: "data", terminalId: record.info.terminalId, data: text });
  }
  /** 逐键输入：回显 + 行编辑 + 回车执行。 */
  input(terminalId, data) {
    const record = this.terminals.get(terminalId);
    if (!record) return { accepted: false, reason: "\u7EC8\u7AEF\u4E0D\u5B58\u5728" };
    if (record.info.state !== "ready") return { accepted: false, reason: "\u7EC8\u7AEF\u5DF2\u7ED3\u675F" };
    record.lastActivity = this.now();
    let echo = "";
    for (const ch of data) {
      const code = ch.codePointAt(0) ?? 0;
      if (ch === "\r" || ch === "\n") {
        echo += "\r\n";
        this.pushData(record, echo);
        echo = "";
        void this.submit(record);
        continue;
      }
      if (code === 127 || code === 8) {
        if (record.line.cursor > 0) {
          const chars2 = [...record.line.buffer];
          chars2.splice(record.line.cursor - 1, 1);
          record.line.buffer = chars2.join("");
          record.line.cursor -= 1;
          echo += "\b \b";
        }
        continue;
      }
      if (code === 3) {
        echo += "^C\r\n";
        this.pushData(record, echo);
        echo = "";
        record.line.buffer = "";
        record.line.cursor = 0;
        record.line.historyIndex = -1;
        record.abort?.abort();
        if (!record.line.running) this.pushData(record, this.renderPrompt(record));
        continue;
      }
      if (code === 4) {
        if (record.line.buffer.length === 0) {
          this.pushData(record, ANSI.dim + "exit" + ANSI.reset + "\r\n");
          this.close(terminalId, "eof");
          return { accepted: true };
        }
        continue;
      }
      if (code === 12) {
        this.pushData(record, ANSI.clear);
        echo = "";
        if (!record.line.running) this.pushData(record, this.renderPrompt(record) + record.line.buffer);
        continue;
      }
      if (code === 1) {
        record.line.cursor = 0;
        continue;
      }
      if (code === 5) {
        record.line.cursor = [...record.line.buffer].length;
        continue;
      }
      if (code === 21) {
        record.line.buffer = "";
        record.line.cursor = 0;
        echo += "\r" + ANSI.clear.replace("\x1B[2J", "") + this.renderPrompt(record);
        continue;
      }
      if (code === 23) {
        const chars2 = [...record.line.buffer];
        while (chars2.length > 0 && /\s/.test(chars2[chars2.length - 1] ?? "")) chars2.pop();
        while (chars2.length > 0 && !/\s/.test(chars2[chars2.length - 1] ?? "")) chars2.pop();
        record.line.buffer = chars2.join("");
        record.line.cursor = chars2.length;
        echo += "\r\x1B[K" + this.renderPrompt(record) + record.line.buffer;
        continue;
      }
      if (code === 9) {
        const candidates = record.engine.complete(record.line.buffer, record.line.cursor);
        if (candidates.length === 1) {
          const head = [...record.line.buffer].slice(0, record.line.cursor).join("");
          const tail = [...record.line.buffer].slice(record.line.cursor).join("");
          const lastSpace = head.lastIndexOf(" ");
          const word = head.slice(lastSpace + 1);
          const completion = candidates[0].slice(word.length);
          record.line.buffer = head + completion + tail;
          record.line.cursor += [...completion].length;
          echo += completion;
        } else if (candidates.length > 1) {
          this.pushData(record, echo + "\r\n" + ANSI.dim + candidates.join("  ") + ANSI.reset + "\r\n" + this.renderPrompt(record) + record.line.buffer);
          echo = "";
        }
        continue;
      }
      if (code === 27) {
        const pendingEscape = record.escape ?? "";
        record.escape = pendingEscape + ch;
        continue;
      }
      const escapeBuffer = record.escape ?? "";
      if (escapeBuffer.length > 0) {
        const full = escapeBuffer + ch;
        record.escape = "";
        if (full === "\x1B[A" || full === "\x1BOA") {
          this.historyStep(record, -1);
        } else if (full === "\x1B[B" || full === "\x1BOB") {
          this.historyStep(record, 1);
        }
        continue;
      }
      if (code < 32) continue;
      const chars = [...record.line.buffer];
      chars.splice(record.line.cursor, 0, ch);
      record.line.buffer = chars.join("");
      record.line.cursor += 1;
      echo += ch;
    }
    if (echo.length > 0) this.pushData(record, echo);
    return { accepted: true };
  }
  historyStep(record, direction) {
    if (record.history.length === 0) return;
    if (record.line.historyIndex === -1) {
      record.line.scratch = record.line.buffer;
      record.line.historyIndex = record.history.length;
    }
    let next = record.line.historyIndex + direction;
    if (next < 0) next = 0;
    if (next > record.history.length) next = record.history.length;
    record.line.historyIndex = next;
    record.line.buffer = next === record.history.length ? record.line.scratch : record.history[next] ?? "";
    record.line.cursor = [...record.line.buffer].length;
    this.pushData(record, "\r\x1B[K" + this.renderPrompt(record) + record.line.buffer);
  }
  async submit(record) {
    const raw = record.line.buffer;
    record.line.buffer = "";
    record.line.cursor = 0;
    record.line.historyIndex = -1;
    record.line.scratch = "";
    const line = raw.trim();
    if (line.length === 0) {
      this.pushData(record, this.renderPrompt(record));
      return;
    }
    if (record.history[record.history.length - 1] !== line) {
      record.history.push(line);
      if (record.history.length > HISTORY_LIMIT) record.history.shift();
    }
    record.line.running = true;
    record.abort = new AbortController();
    try {
      const result = await record.engine.run(raw);
      if (result.exit) {
        this.pushData(record, ANSI.dim + "bye" + ANSI.reset + "\r\n");
        this.close(record.info.terminalId, "exit");
        return;
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.pushData(record, ANSI.danger + "loopsoar: " + message + ANSI.reset + "\r\n");
    } finally {
      record.line.running = false;
      record.abort = null;
      if (record.info.state === "ready") this.pushData(record, this.renderPrompt(record));
    }
  }
  resize(_terminalId, cols, rows) {
    void _terminalId;
    return { applied: true, cols, rows };
  }
  history(terminalId) {
    return this.terminals.get(terminalId)?.ring ?? "";
  }
  close(terminalId, reason = "closed") {
    const record = this.terminals.get(terminalId);
    if (!record || record.closing) return;
    record.closing = true;
    record.abort?.abort();
    try {
      record.engine.dispose();
    } catch {
    }
    record.info.state = "closed";
    record.info.reason = reason;
    this.emit({ type: "state", terminal: { ...record.info } });
    this.emit({ type: "exit", terminalId, code: 0, signal: null });
  }
  closeSession(sessionId) {
    let count = 0;
    for (const record of this.terminals.values()) {
      if (record.info.sessionId !== sessionId) continue;
      if (record.info.state === "closed") continue;
      this.close(record.info.terminalId, "session-closed");
      count += 1;
    }
    return count;
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    for (const info of this.list()) this.close(info.terminalId, "dispose");
    this.terminals.clear();
    this.listeners.clear();
  }
};

// packages/mobile-host/src/terminalBackend.ts
function toTerminalInfo(info) {
  return {
    terminalId: info.terminalId,
    sessionId: info.sessionId,
    // 前端把 profile 当 key 用（显示 shell 名）；内置档沿用 "loopsoar"。
    profile: info.profile,
    label: info.label,
    cwd: info.cwd,
    state: info.state,
    startedAt: info.startedAt,
    ...info.reason ? { reason: info.reason } : {}
  };
}
function asTerminalBackend(manager) {
  if (manager instanceof Object && "rootDir" in manager && !("shellRegistry" in manager)) {
    const shell = manager;
    return {
      start: async (opts) => toTerminalInfo(await shell.start(opts)),
      input: (terminalId, data) => shell.input(terminalId, data),
      resize: (terminalId, cols, rows) => shell.resize(terminalId, cols, rows),
      close: (terminalId, reason) => shell.close(terminalId, reason),
      closeSession: (sessionId) => shell.closeSession(sessionId),
      history: (terminalId) => shell.history(terminalId),
      list: () => shell.list().map(toTerminalInfo),
      listBySession: (sessionId) => shell.listBySession(sessionId).map(toTerminalInfo),
      onEvent: (listener) => shell.onEvent((event) => {
        if (event.type === "state") listener({ type: "state", terminal: toTerminalInfo(event.terminal) });
        else listener(event);
      }),
      dispose: () => shell.dispose()
    };
  }
  const sys = manager;
  return {
    start: (opts) => sys.start(opts),
    input: (terminalId, data) => sys.input(terminalId, data),
    resize: (terminalId, cols, rows) => sys.resize(terminalId, cols, rows),
    close: (terminalId, reason) => sys.close(terminalId, reason),
    closeSession: (sessionId) => sys.closeSession(sessionId),
    history: (terminalId) => sys.history(terminalId),
    list: () => sys.list(),
    listBySession: (sessionId) => sys.listBySession(sessionId),
    onEvent: (listener) => sys.onEvent(listener),
    dispose: () => sys.dispose()
  };
}

// packages/mobile-host/src/terminalBridge.ts
function splitTerminalInput(data, maxBytes = MOBILE_HOST_TERMINAL_INPUT_CHUNK_BYTES) {
  const bytes = Buffer.from(data, "utf8");
  if (bytes.length <= maxBytes) return [data];
  const chunks = [];
  let start = 0;
  while (start < bytes.length) {
    let end = Math.min(bytes.length, start + maxBytes);
    while (end > start && end < bytes.length && (bytes[end] & 192) === 128) end -= 1;
    if (end > start && end < bytes.length && bytes[end] === 10 && bytes[end - 1] === 13) end += 1;
    if (end === start) end = Math.min(bytes.length, start + 1);
    chunks.push(bytes.subarray(start, end).toString("utf8"));
    start = end;
  }
  return chunks;
}
function rawToString(raw) {
  if (typeof raw === "string") return raw;
  if (Array.isArray(raw)) return Buffer.concat(raw);
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  return raw;
}
function attachTerminalSocket(socket, manager, opts = {}) {
  const send = (message) => {
    if (socket.readyState !== 1) return;
    try {
      socket.send(encodeTerminalServerMessage(message));
    } catch {
    }
  };
  if (opts.sessionId) {
    for (const terminal of manager.listBySession(opts.sessionId)) {
      send({ type: "terminal.state", terminal });
      const history = manager.history(terminal.terminalId);
      if (history.length > 0) send({ type: "terminal.history", terminalId: terminal.terminalId, data: history });
    }
  }
  const offEvents = manager.onEvent((event) => {
    switch (event.type) {
      case "state":
        send({ type: "terminal.state", terminal: event.terminal });
        break;
      case "data":
        send({ type: "terminal.data", terminalId: event.terminalId, data: event.data });
        break;
      case "exit":
        send({ type: "terminal.exit", terminalId: event.terminalId, code: event.code, ...event.signal ? { signal: event.signal } : {} });
        break;
      case "error":
        send({ type: "terminal.error", code: event.code, message: event.terminalId ? event.terminalId + ": " + event.message : event.message });
        break;
    }
  });
  const handle = async (raw) => {
    let message;
    try {
      message = parseTerminalClientMessage(raw);
    } catch (err) {
      if (err instanceof TerminalProtocolError) {
        send({ type: "terminal.error", code: err.code, message: err.message });
      } else {
        send({ type: "terminal.error", code: "invalid_payload", message: err instanceof Error ? err.message : String(err) });
      }
      return;
    }
    try {
      switch (message.type) {
        case "terminal.profiles": {
          const profiles = opts.profiles ? await opts.profiles.detectAll() : [];
          send({ type: "terminal.profiles", ...message.requestId ? { requestId: message.requestId } : {}, profiles });
          break;
        }
        case "terminal.open": {
          const terminal = await manager.start({
            sessionId: message.sessionId ?? opts.sessionId ?? "mobile-terminal",
            ...message.profile ? { profile: message.profile } : {},
            ...message.cwd ? { cwd: message.cwd } : {},
            ...message.label ? { label: message.label } : {}
          });
          send({ type: "terminal.opened", ...message.requestId ? { requestId: message.requestId } : {}, terminal });
          break;
        }
        case "terminal.input": {
          for (const chunk of splitTerminalInput(message.data)) {
            const result = manager.input(message.terminalId, chunk);
            if (!result.accepted) {
              send({ type: "terminal.error", code: "blocked", message: message.terminalId + ": " + (result.reason ?? "\u8F93\u5165\u88AB\u62D2\u7EDD") });
              break;
            }
          }
          break;
        }
        case "terminal.resize": {
          const result = manager.resize(message.terminalId, message.cols, message.rows);
          send({ type: "terminal.resize_ack", terminalId: message.terminalId, applied: result.applied, cols: result.cols, rows: result.rows });
          break;
        }
        case "terminal.close":
          manager.close(message.terminalId, "client-close");
          break;
        case "terminal.close_session":
          manager.closeSession(message.sessionId);
          break;
      }
    } catch (err) {
      const code = typeof err?.code === "string" ? String(err.code) : "internal_error";
      const message2 = err instanceof Error ? err.message : String(err);
      const suggestion = err?.suggestion;
      send({ type: "terminal.error", code, message: typeof suggestion === "string" ? message2 + "\uFF08" + suggestion + "\uFF09" : message2 });
    }
  };
  const onMessage = (raw) => {
    void handle(rawToString(raw));
  };
  socket.on("message", onMessage);
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    offEvents();
    socket.off("message", onMessage);
  };
  socket.on("close", cleanup);
  socket.on("error", cleanup);
  return cleanup;
}

// packages/mobile-host/src/todos.ts
var MAX_ITEMS = 60;
function normalizeStatus(raw) {
  return raw === "completed" || raw === "in_progress" ? raw : "pending";
}
var TodoStore = class {
  bySession = /* @__PURE__ */ new Map();
  listeners = /* @__PURE__ */ new Set();
  onChange(listener) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  list(sessionId) {
    return [...this.bySession.get(sessionId) ?? []];
  }
  /** 整体替换（工具语义：模型每次给全量清单，避免「追加还是覆盖」的歧义）。 */
  replace(sessionId, todos) {
    const list = Array.isArray(todos) ? todos : [];
    const next = [];
    for (const raw of list.slice(0, MAX_ITEMS)) {
      const item = raw ?? {};
      const content = typeof item.content === "string" ? item.content.trim() : "";
      if (!content) continue;
      next.push({ content, status: normalizeStatus(item.status) });
    }
    this.bySession.set(sessionId, next);
    for (const listener of this.listeners) {
      try {
        listener(sessionId, [...next]);
      } catch {
      }
    }
    return next;
  }
  clear(sessionId) {
    this.bySession.delete(sessionId);
  }
};

// packages/mobile-host/src/tools.ts
var import_node_fs19 = __toESM(require("node:fs"), 1);
var import_node_path21 = __toESM(require("node:path"), 1);
var MAX_READ_BYTES = 512 * 1024;
var MAX_LIST_ENTRIES = 500;
var MAX_GREP_HITS = 200;
var SKIP_DIRS = /* @__PURE__ */ new Set(["node_modules", ".git", "dist", "build", ".loopsoar", "__pycache__", ".venv"]);
var TEXT_EXT = /.(txt|md|markdown|json|jsonc|ya?ml|toml|ini|conf|cfg|log|csv|tsv|html?|css|scss|less|js|mjs|cjs|jsx|ts|tsx|vue|svelte|py|rb|go|rs|java|kt|kts|swift|c|h|cc|cpp|hpp|cs|php|sh|bash|zsh|ps1|bat|cmd|sql|xml|svg|gitignore|env|lock)$/i;
function resolveInside2(root, relative) {
  const rootResolved = import_node_path21.default.resolve(root);
  const target = import_node_path21.default.resolve(rootResolved, relative || ".");
  if (target !== rootResolved && !target.startsWith(rootResolved + import_node_path21.default.sep)) {
    return { ok: false, reason: "\u8DEF\u5F84\u8D8A\u754C\uFF1A\u53EA\u80FD\u8BBF\u95EE\u5DE5\u4F5C\u533A\u5185\u7684\u6587\u4EF6" };
  }
  return { ok: true, target, rel: import_node_path21.default.relative(rootResolved, target) || "." };
}
function isProbablyText(file, buffer) {
  if (TEXT_EXT.test(file)) return true;
  const probe = buffer.subarray(0, 4096);
  return !probe.includes(0);
}
function diffStat(oldText, newText) {
  const oldSet = /* @__PURE__ */ new Map();
  for (const line of oldText.split("\n")) oldSet.set(line, (oldSet.get(line) ?? 0) + 1);
  let added = 0;
  for (const line of newText.split("\n")) {
    const count = oldSet.get(line) ?? 0;
    if (count > 0) oldSet.set(line, count - 1);
    else added += 1;
  }
  return { add: added, del: [...oldSet.values()].reduce((sum, n) => sum + n, 0) };
}
function registerMobileTools(deps) {
  const { registry, workspaceRoot, memory, skills, todos, ask } = deps;
  registry.register({
    name: "file_read",
    description: "\u8BFB\u53D6\u5DE5\u4F5C\u533A\u5185\u6587\u672C\u6587\u4EF6\uFF08\u652F\u6301 offset/limit \u5206\u9875\uFF0C\u5355\u4F4D\u5B57\u7B26\uFF09\uFF1B\u56FE\u7247\u7B49\u4E8C\u8FDB\u5236\u6587\u4EF6\u4F1A\u63D0\u793A\u6539\u7528\u9644\u4EF6",
    permissions: { read: true },
    schema: z.object({
      path: z.string().min(1).max(1e3),
      offset: z.number().int().min(0).optional(),
      limit: z.number().int().min(1).max(2e5).optional()
    }),
    execute: async (ctx) => {
      const params = ctx.params ?? {};
      const resolved = resolveInside2(workspaceRoot(), String(params.path ?? ""));
      if (!resolved.ok) return { ok: false, content: "[\u9519\u8BEF] " + resolved.reason };
      try {
        const buffer = import_node_fs19.default.readFileSync(resolved.target);
        if (!isProbablyText(resolved.target, buffer)) {
          return {
            ok: false,
            content: "[\u63D0\u793A] \u8FD9\u662F\u4E8C\u8FDB\u5236/\u56FE\u7247\u6587\u4EF6\uFF0Cfile_read \u53EA\u80FD\u8BFB\u6587\u672C\u3002\u79FB\u52A8\u7AEF\u6CA1\u6709\u622A\u56FE\u5DE5\u5177\uFF1A\u8BF7\u8BA9\u7528\u6237\u628A\u56FE\u7247\u4F5C\u4E3A\u9644\u4EF6\u53D1\u9001\u5230\u804A\u5929\u91CC\uFF08\u8BBE\u7F6E \xB7 \u9AD8\u7EA7\u91CC\u53EF\u786E\u8BA4\u56FE\u7247\u8F93\u5165\u5DF2\u5F00\u542F\uFF09\u3002"
          };
        }
        const text = buffer.toString("utf8");
        const offset = Math.max(0, params.offset ?? 0);
        const limit = Math.min(MAX_READ_BYTES, params.limit ?? MAX_READ_BYTES);
        const sliced = text.slice(offset, offset + limit);
        const truncated = offset + limit < text.length;
        return {
          ok: true,
          content: truncated ? `${sliced}

[\u5DF2\u622A\u65AD] \u6587\u4EF6\u5171 ${text.length} \u5B57\u7B26\uFF0C\u672C\u6B21\u8BFB\u53D6 ${offset}\u2013${offset + limit}\uFF1B\u7EE7\u7EED\u8BFB\u8BF7\u4F20 offset=${offset + limit}` : sliced
        };
      } catch (err) {
        return { ok: false, content: "[\u9519\u8BEF] \u8BFB\u53D6\u5931\u8D25\uFF1A" + (err instanceof Error ? err.message : String(err)) };
      }
    }
  });
  registry.register({
    name: "file_write",
    description: "\u5728\u5DE5\u4F5C\u533A\u5185\u65B0\u5EFA\u6216\u8986\u76D6\u6587\u4EF6\uFF08\u81EA\u52A8\u5EFA\u7236\u76EE\u5F55\uFF09\uFF1B\u8FD4\u56DE +/\u2212 \u884C\u6570\u6458\u8981",
    permissions: { write: true },
    schema: z.object({ path: z.string().min(1).max(1e3), content: z.string().max(2e6) }),
    execute: async (ctx) => {
      const params = ctx.params ?? {};
      const resolved = resolveInside2(workspaceRoot(), String(params.path ?? ""));
      if (!resolved.ok) return { ok: false, content: "[\u9519\u8BEF] " + resolved.reason };
      const guard = sensitivePathReason(resolved.rel);
      if (guard) {
        const label = guard === "sensitive" ? "\u654F\u611F\u6587\u4EF6" : "\u53D7\u4FDD\u62A4\u6E90\u4EE3\u7801\u76EE\u5F55";
        return { ok: false, content: `[\u9519\u8BEF] ${label}\u4E0D\u5141\u8BB8\u76F4\u63A5\u5199\u5165\uFF1A${resolved.rel}\uFF08\u8BF7\u8BA9\u7528\u6237\u624B\u52A8\u4FEE\u6539\uFF09` };
      }
      try {
        const next = params.content ?? "";
        const old = import_node_fs19.default.existsSync(resolved.target) && import_node_fs19.default.statSync(resolved.target).isFile() ? import_node_fs19.default.readFileSync(resolved.target, "utf8").slice(0, 2e5) : "";
        import_node_fs19.default.mkdirSync(import_node_path21.default.dirname(resolved.target), { recursive: true });
        import_node_fs19.default.writeFileSync(resolved.target, next, "utf8");
        const stat2 = diffStat(old, next);
        return { ok: true, content: `\u5DF2\u5199\u5165 ${resolved.rel}\uFF08+${stat2.add} \u2212${stat2.del} \u884C\uFF0C${next.length} \u5B57\u7B26\uFF09` };
      } catch (err) {
        return { ok: false, content: "[\u9519\u8BEF] \u5199\u5165\u5931\u8D25\uFF1A" + (err instanceof Error ? err.message : String(err)) };
      }
    }
  });
  registry.register({
    name: "file_list",
    description: "\u5217\u51FA\u5DE5\u4F5C\u533A\u5185\u67D0\u4E2A\u76EE\u5F55\u7684\u6587\u4EF6\u4E0E\u5B50\u76EE\u5F55\uFF08\u4E0D\u9012\u5F52\uFF0C\u9ED8\u8BA4\u5DE5\u4F5C\u533A\u6839\uFF09",
    permissions: { read: true },
    schema: z.object({ path: z.string().max(1e3).optional() }),
    execute: async (ctx) => {
      const params = ctx.params ?? {};
      const resolved = resolveInside2(workspaceRoot(), String(params.path ?? ""));
      if (!resolved.ok) return { ok: false, content: "[\u9519\u8BEF] " + resolved.reason };
      try {
        const entries = import_node_fs19.default.readdirSync(resolved.target, { withFileTypes: true }).slice(0, MAX_LIST_ENTRIES);
        if (entries.length === 0) return { ok: true, content: `\uFF08\u7A7A\u76EE\u5F55\uFF09${resolved.rel}` };
        const lines = entries.map((entry) => {
          if (entry.isDirectory()) return entry.name + "/";
          try {
            const size = import_node_fs19.default.statSync(import_node_path21.default.join(resolved.target, entry.name)).size;
            return `${entry.name}  (${size} B)`;
          } catch {
            return entry.name;
          }
        });
        return { ok: true, content: `${resolved.rel} \u4E0B\u5171 ${entries.length} \u9879\uFF1A
` + lines.join("\n") };
      } catch (err) {
        return { ok: false, content: "[\u9519\u8BEF] \u5217\u76EE\u5F55\u5931\u8D25\uFF1A" + (err instanceof Error ? err.message : String(err)) };
      }
    }
  });
  registry.register({
    name: "grep",
    description: "\u5728\u5DE5\u4F5C\u533A\u5185\u6309\u6B63\u5219\u641C\u7D22\u6587\u672C\uFF08\u8DF3\u8FC7 node_modules/.git/dist \u7B49\u76EE\u5F55\uFF09\uFF0C\u8FD4\u56DE\u6587\u4EF6:\u884C\u53F7:\u5185\u5BB9",
    permissions: { read: true },
    schema: z.object({
      pattern: z.string().min(1).max(500),
      path: z.string().max(1e3).optional(),
      include: z.string().max(200).optional()
    }),
    execute: async (ctx) => {
      const params = ctx.params ?? {};
      let regex;
      try {
        regex = new RegExp(String(params.pattern ?? ""), "g");
      } catch (err) {
        return { ok: false, content: "[\u9519\u8BEF] \u6B63\u5219\u4E0D\u5408\u6CD5\uFF1A" + (err instanceof Error ? err.message : String(err)) };
      }
      const resolved = resolveInside2(workspaceRoot(), String(params.path ?? ""));
      if (!resolved.ok) return { ok: false, content: "[\u9519\u8BEF] " + resolved.reason };
      const includeRe = params.include ? new RegExp(params.include.replace(/[.+^$${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*"), "i") : null;
      const hits = [];
      let scanned = 0;
      const walk = (dir, depth) => {
        if (hits.length >= MAX_GREP_HITS || depth > 8) return;
        let entries;
        try {
          entries = import_node_fs19.default.readdirSync(dir, { withFileTypes: true });
        } catch {
          return;
        }
        for (const entry of entries) {
          if (hits.length >= MAX_GREP_HITS) return;
          if (entry.name.startsWith(".") || SKIP_DIRS.has(entry.name)) continue;
          const full = import_node_path21.default.join(dir, entry.name);
          if (entry.isDirectory()) {
            walk(full, depth + 1);
            continue;
          }
          if (!entry.isFile()) continue;
          if (includeRe && !includeRe.test(entry.name)) continue;
          if (!TEXT_EXT.test(entry.name)) continue;
          let text;
          try {
            const stat2 = import_node_fs19.default.statSync(full);
            if (stat2.size > 2 * 1024 * 1024) continue;
            text = import_node_fs19.default.readFileSync(full, "utf8");
          } catch {
            continue;
          }
          scanned += 1;
          const lines = text.split("\n");
          for (let i = 0; i < lines.length; i += 1) {
            regex.lastIndex = 0;
            if (!regex.test(lines[i] ?? "")) continue;
            hits.push(`${import_node_path21.default.relative(workspaceRoot(), full)}:${i + 1}:${(lines[i] ?? "").slice(0, 240)}`);
            if (hits.length >= MAX_GREP_HITS) return;
          }
        }
      };
      walk(resolved.target, 0);
      if (hits.length === 0) return { ok: true, content: `\u6CA1\u6709\u5339\u914D\uFF08\u626B\u63CF ${scanned} \u4E2A\u6587\u4EF6\uFF09` };
      return {
        ok: true,
        content: hits.join("\n") + (hits.length >= MAX_GREP_HITS ? `
\u2026\u5DF2\u8FBE ${MAX_GREP_HITS} \u6761\u4E0A\u9650` : "")
      };
    }
  });
  registry.register({
    name: "web_search",
    description: "\u8054\u7F51\u641C\u7D22\u7F51\u9875\uFF0C\u8FD4\u56DE\u6807\u9898/\u94FE\u63A5/\u6458\u8981\uFF08Bing \u6216 DuckDuckGo\uFF09",
    permissions: { network: true },
    schema: z.object({ query: z.string().min(1).max(500), maxResults: z.number().int().min(1).max(10).optional() }),
    execute: async (ctx) => {
      const params = ctx.params ?? {};
      const query = String(params.query ?? "").trim();
      if (!query) return { ok: false, content: "[\u9519\u8BEF] \u7F3A\u5C11 query" };
      const engine = deps.searchEngine();
      const url = engine === "duckduckgo" ? `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}` : `https://www.bing.com/search?q=${encodeURIComponent(query)}`;
      try {
        const response = await safeFetch(url, { timeoutMs: 15e3, maxChars: 2e5 }, deps.platform);
        if (response.status < 200 || response.status >= 300) {
          return { ok: false, content: `[\u9519\u8BEF] \u641C\u7D22\u5931\u8D25\uFF1AHTTP ${response.status}` };
        }
        const results = engine === "duckduckgo" ? parseDdg(response.text) : parseBing(response.text);
        if (results.length === 0) return { ok: true, content: `\u6CA1\u6709\u627E\u5230\u4E0E\u300C${query}\u300D\u76F8\u5173\u7684\u7ED3\u679C\uFF08\u53EF\u80FD\u662F\u53CD\u722C\u9875\uFF09` };
        return { ok: true, content: results.slice(0, params.maxResults ?? 5).join("\n") };
      } catch (err) {
        return { ok: false, content: "[\u9519\u8BEF] " + (err instanceof Error ? err.message : String(err)) };
      }
    }
  });
  registry.register({
    name: "web_fetch",
    description: "\u6293\u53D6\u4E00\u4E2A\u7F51\u9875\u5E76\u8FD4\u56DE\u6B63\u6587\u6587\u672C\uFF08\u53BB\u6807\u7B7E\uFF0C\u6700\u957F 60k \u5B57\u7B26\uFF09",
    permissions: { network: true },
    schema: z.object({ url: z.string().min(4).max(2e3) }),
    execute: async (ctx) => {
      const params = ctx.params ?? {};
      const url = String(params.url ?? "").trim();
      if (!/^https?:\/\//i.test(url)) return { ok: false, content: "[\u9519\u8BEF] \u53EA\u652F\u6301 http/https \u5730\u5740" };
      try {
        const response = await safeFetch(url, { timeoutMs: 2e4, maxChars: 4e5 }, deps.platform);
        const text = htmlToText(response.text).slice(0, 6e4);
        return {
          ok: response.status >= 200 && response.status < 400,
          content: `HTTP ${response.status}  ${response.finalUrl}

${text || "\uFF08\u65E0\u6B63\u6587\uFF09"}`
        };
      } catch (err) {
        return { ok: false, content: "[\u9519\u8BEF] " + (err instanceof Error ? err.message : String(err)) };
      }
    }
  });
  registry.register({
    name: "memory_search",
    description: "\u5728\u672C\u673A\u8BB0\u5FC6\u5E93\u91CC\u68C0\u7D22\u4E0E\u5173\u952E\u8BCD\u76F8\u5173\u7684\u65E2\u5F80\u4E8B\u5B9E",
    permissions: { read: true },
    schema: z.object({ query: z.string().min(1).max(300), limit: z.number().int().min(1).max(20).optional() }),
    execute: async (ctx) => {
      const params = ctx.params ?? {};
      const items = memory.list(String(params.query ?? ""), params.limit ?? 8);
      if (items.length === 0) return { ok: true, content: "\u6CA1\u6709\u547D\u4E2D\u8BB0\u5FC6\u3002" };
      return {
        ok: true,
        content: items.map((item, index) => `${index + 1}. [${item.id}] ${item.text}${item.tags.length ? `\uFF08${item.tags.join("/")}\uFF09` : ""}`).join("\n")
      };
    }
  });
  registry.register({
    name: "memory_add",
    description: "\u628A\u4E00\u6761\u503C\u5F97\u957F\u671F\u8BB0\u4F4F\u7684\u4E8B\u5B9E\u5199\u8FDB\u672C\u673A\u8BB0\u5FC6\u5E93",
    permissions: { read: true },
    schema: z.object({
      text: z.string().min(1).max(2e3),
      tags: z.array(z.string().max(40)).max(8).optional()
    }),
    execute: async (ctx) => {
      const params = ctx.params ?? {};
      const text = String(params.text ?? "").trim();
      if (!text) return { ok: false, content: "[\u9519\u8BEF] \u7F3A\u5C11 text" };
      const added = memory.add(text, { tags: params.tags ?? [], source: "agent" });
      if (added.length === 0) return { ok: true, content: "\u5DF2\u5B58\u5728\u7684\u76F8\u8FD1\u8BB0\u5FC6\u88AB\u66F4\u65B0\uFF08\u672A\u65B0\u589E\u6761\u76EE\uFF09\u3002" };
      return { ok: true, content: `\u5DF2\u8BB0\u4F4F\uFF08${added[0]?.id ?? "?"}\uFF09\uFF1A${text.slice(0, 200)}` };
    }
  });
  registry.register({
    name: "skill_list",
    description: "\u5217\u51FA\u672C\u673A\u5DF2\u5B89\u88C5\u7684\u6280\u80FD\uFF08SKILL.md \u540D\u79F0\u4E0E\u7528\u9014\uFF09",
    permissions: { read: true },
    schema: z.object({}),
    execute: async () => {
      const list = skills.list();
      if (list.length === 0) return { ok: true, content: "\u672C\u673A\u8FD8\u6CA1\u6709\u5B89\u88C5\u6280\u80FD\uFF08\u628A SKILL.md \u653E\u8FDB \u6570\u636E\u76EE\u5F55/skills/<\u540D\u5B57>/\uFF09\u3002" };
      return { ok: true, content: list.map((item) => `- ${item.name}\uFF1A${item.description || "\uFF08\u65E0\u63CF\u8FF0\uFF09"}`).join("\n") };
    }
  });
  registry.register({
    name: "skill_read",
    description: "\u8BFB\u53D6\u67D0\u4E2A\u6280\u80FD\u7684\u5B8C\u6574 SKILL.md \u6B63\u6587",
    permissions: { read: true },
    schema: z.object({ name: z.string().min(1).max(120) }),
    execute: async (ctx) => {
      const params = ctx.params ?? {};
      const entry = skills.get(String(params.name ?? ""));
      if (!entry) return { ok: false, content: `[\u9519\u8BEF] \u6CA1\u6709\u8FD9\u4E2A\u6280\u80FD\uFF1A${params.name}` };
      return { ok: true, content: entry.body };
    }
  });
  registry.register({
    name: "todo_write",
    description: "\u5199\u5165/\u66FF\u6362\u5F53\u524D\u4F1A\u8BDD\u7684\u5F85\u529E\u6E05\u5355\uFF08\u6BCF\u9879 content + status: pending|in_progress|completed\uFF09\uFF0C\u7528\u6237\u754C\u9762\u4F1A\u5B9E\u65F6\u663E\u793A",
    permissions: { read: true },
    schema: z.object({
      todos: z.array(
        z.object({
          content: z.string().min(1).max(200),
          status: z.enum(["pending", "in_progress", "completed"])
        })
      ).max(40)
    }),
    execute: async (ctx) => {
      const params = ctx.params ?? {};
      const sessionId = ctx.sessionId ?? "default";
      const next = todos.replace(sessionId, params.todos);
      if (next.length === 0) return { ok: true, content: "\u5F85\u529E\u5DF2\u6E05\u7A7A\u3002" };
      const done2 = next.filter((item) => item.status === "completed").length;
      return {
        ok: true,
        content: `\u5F85\u529E\u5DF2\u66F4\u65B0\uFF08${done2}/${next.length} \u5B8C\u6210\uFF09\uFF1A
` + next.map((item) => `- [${item.status}] ${item.content}`).join("\n")
      };
    }
  });
  registry.register({
    name: "ask_user",
    description: "\u5411\u7528\u6237\u63D0\u95EE\u5E76\u7B49\u5F85\u56DE\u7B54\uFF08\u624B\u673A\u4E0A\u5F39\u5361\u7247\uFF09\uFF1Boptions \u7ED9\u5B9A\u65F6\u662F\u53EF\u9009\u9879\uFF0C\u7528\u6237\u4E5F\u53EF\u4EE5\u81EA\u7531\u8F93\u5165",
    permissions: { read: true },
    schema: z.object({
      question: z.string().min(1).max(1e3),
      header: z.string().max(60).optional(),
      options: z.array(z.string().max(120)).max(6).optional()
    }),
    execute: async (ctx) => {
      const params = ctx.params ?? {};
      const question = String(params.question ?? "").trim();
      if (!question) return { ok: false, content: "[\u9519\u8BEF] \u7F3A\u5C11 question" };
      const result = await ask.ask({
        question,
        ...params.header ? { header: params.header } : {},
        ...params.options && params.options.length > 0 ? { options: params.options } : {},
        ...ctx.sessionId ? { sessionId: ctx.sessionId } : {}
      });
      if (!result.answered) return { ok: true, content: "[\u7528\u6237\u672A\u56DE\u7B54] \u6CA1\u6709\u5F97\u5230\u7B54\u590D\uFF08\u8D85\u65F6\u6216\u8DF3\u8FC7\uFF09\u3002\u8BF7\u57FA\u4E8E\u5408\u7406\u9ED8\u8BA4\u7EE7\u7EED\uFF0C\u5E76\u5728\u56DE\u590D\u91CC\u8BF4\u660E\u4F60\u5047\u5B9A\u4E86\u4EC0\u4E48\u3002" };
      return { ok: true, content: "[\u7528\u6237\u56DE\u7B54] " + result.answer };
    }
  });
}
var ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  hellip: "\u2026",
  mdash: "\u2014",
  ndash: "\u2013",
  ldquo: "\u201C",
  rdquo: "\u201D",
  lsquo: "\u2018",
  rsquo: "\u2019",
  middot: "\xB7"
};
function decodeEntities2(text) {
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (raw, body) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      const code = Number.parseInt(body.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : raw;
    }
    if (body.startsWith("#")) {
      const code = Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : raw;
    }
    return ENTITIES[body.toLowerCase()] ?? raw;
  });
}
function stripTags(html) {
  return decodeEntities2(
    html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<br\s*\/?>/gi, "\n").replace(/<\/(?:p|div|li|h[1-6]|tr|section|article)>/gi, "\n").replace(/<[^>]*>/g, " ")
  ).replace(/[ \t\u00a0]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
}
function htmlToText(html) {
  return stripTags(html);
}
function attrOf(attrs, name) {
  const match = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i").exec(attrs);
  return match ? match[2] ?? match[3] ?? "" : "";
}
function resolveHref(href, baseUrl) {
  const raw = decodeEntities2(href.trim());
  if (!raw || /^(?:javascript|mailto|data|tel|file):/i.test(raw)) return null;
  try {
    const url = new URL(raw.startsWith("//") ? "https:" + raw : raw, baseUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.toString();
  } catch {
    return null;
  }
}
function parseBing(html) {
  const out = [];
  const blockRe = /<li\b([^>]*)>([\s\S]*?)<\/li>/gi;
  let match;
  while ((match = blockRe.exec(html)) !== null) {
    if (!/\bb_algo\b/.test(attrOf(match[1] ?? "", "class"))) continue;
    const block2 = match[2] ?? "";
    const titleMatch = /<h2\b[^>]*>[\s\S]*?<a\b([^>]*)>([\s\S]*?)<\/a>/i.exec(block2);
    if (!titleMatch) continue;
    const url = resolveHref(attrOf(titleMatch[1] ?? "", "href"), "https://www.bing.com/");
    if (!url) continue;
    const title = stripTags(titleMatch[2] ?? "") || url;
    const p = /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(block2);
    const snippet = p ? stripTags(p[1] ?? "").slice(0, 300) : "";
    out.push(`${out.length + 1}. ${title}
   ${url}${snippet ? "\n   " + snippet : ""}`);
    if (out.length >= 10) break;
  }
  return out;
}
function parseDdg(html) {
  const out = [];
  const anchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = anchorRe.exec(html)) !== null) {
    if (!/\bresult__a\b/.test(attrOf(match[1] ?? "", "class"))) continue;
    const href = attrOf(match[1] ?? "", "href");
    let url = resolveHref(href, "https://html.duckduckgo.com/");
    if (!url) continue;
    try {
      const parsed = new URL(url);
      if (parsed.hostname.endsWith("duckduckgo.com") && parsed.pathname === "/l/") {
        const target = parsed.searchParams.get("uddg");
        if (target) url = decodeURIComponent(target);
      }
    } catch {
    }
    const title = stripTags(match[2] ?? "") || url;
    const tail = html.slice(anchorRe.lastIndex, anchorRe.lastIndex + 2e3);
    const snippetMatch = /class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|td|span)>/i.exec(tail);
    const snippet = snippetMatch ? stripTags(snippetMatch[1] ?? "").slice(0, 300) : "";
    out.push(`${out.length + 1}. ${title}
   ${url}${snippet ? "\n   " + snippet : ""}`);
    if (out.length >= 10) break;
  }
  return out;
}

// packages/mobile-host/src/transport.ts
var transportCounter = 0;
var WsKernelTransport = class {
  constructor(socket, opts = {}) {
    this.socket = socket;
    transportCounter += 1;
    this.id = "ws-" + transportCounter;
    this.sendText = opts.sendText ?? ((text) => this.socket.send(text));
  }
  id;
  kind = "ws";
  capabilities = { streaming: true, binary: false };
  sendText;
  /** 推送一批事件（保持 seq 升序）；连接已关闭时静默丢弃。 */
  send(events) {
    if (events.length === 0) return;
    if (this.socket.readyState !== import_websocket.default.OPEN) return;
    const frame = {
      type: "events",
      events: [...events],
      cursor: events[events.length - 1].seq,
      lastSeq: events[events.length - 1].seq
    };
    try {
      this.sendText(JSON.stringify(frame));
    } catch {
    }
  }
  onClose(listener) {
    const handler = () => listener();
    this.socket.on("close", handler);
    return () => this.socket.off("close", handler);
  }
};

// packages/mobile-host/src/server.ts
function nowMs(opts) {
  return opts.now ?? (() => Date.now());
}
function parseCursor(raw) {
  if (!raw) return 0;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
}
function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": String(Buffer.byteLength(text)),
    // P2-5.3：局域网明文 HTTP 上跑 PWA，至少不给嗅探/Referer 泄漏留口子。
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "cache-control": "no-store"
  });
  res.end(text);
}
function rawToString2(raw) {
  if (typeof raw === "string") return raw;
  if (Array.isArray(raw)) return Buffer.concat(raw).toString("utf8");
  if (raw instanceof ArrayBuffer) return Buffer.from(raw).toString("utf8");
  return raw.toString("utf8");
}
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MOBILE_HOST_BODY_LIMIT_BYTES) {
        reject(Object.assign(new Error("\u8BF7\u6C42\u4F53\u8FC7\u5927"), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(Object.assign(new Error("\u8BF7\u6C42\u4F53\u4E0D\u662F\u5408\u6CD5 JSON"), { statusCode: 400 }));
      }
    });
    req.on("error", reject);
  });
}
function asString(value) {
  return typeof value === "string" && value.length > 0 ? value : void 0;
}
function bearerFrom(header) {
  if (!header) return null;
  const match = /^Bearer[ \t]+(.+)$/i.exec(header);
  return match ? match[1].trim() : null;
}
function validSessionId(raw) {
  if (typeof raw !== "string") return void 0;
  return sanitizeSessionId(raw) ?? void 0;
}
function metaOf(event) {
  const meta = {};
  if (event.turn !== void 0) meta.turn = event.turn;
  if (event.step !== void 0) meta.step = event.step;
  return meta;
}
function categoryOfTool(name, permissions) {
  if (name.startsWith("memory_")) return "memory";
  if (name.startsWith("skill_")) return "memory";
  if (name.startsWith("delegate_") || name.startsWith("subagent_") || name === "todo_write" || name === "ask_user") return "agent";
  if (permissions?.browser) return "network";
  if (permissions?.terminal) return "terminal";
  if (permissions?.network) return "network";
  if (permissions?.write) return "write";
  if (permissions?.read) return "read";
  return "other";
}
function planAllowed(category) {
  return category === "read" || category === "memory" || category === "agent";
}
function createMobileHost(opts = {}) {
  const now = nowMs(opts);
  const workspaceRoot = import_node_path22.default.resolve(opts.workspaceRoot ?? process.cwd());
  const dataDir = import_node_path22.default.resolve(opts.dataDir ?? import_node_path22.default.join(process.cwd(), ".loopsoar/mobile-host"));
  const instanceId = (0, import_node_crypto4.randomBytes)(8).toString("hex");
  const bootedAt = now();
  import_node_fs20.default.mkdirSync(dataDir, { recursive: true });
  import_node_fs20.default.mkdirSync(workspaceRoot, { recursive: true });
  const env = opts.env ?? process.env;
  const settings = new SettingsStore(dataDir, {
    ...opts.llmSeed?.baseUrl ?? env.LOOPSOAR_LIVE_BASE_URL ? { baseUrl: opts.llmSeed?.baseUrl ?? env.LOOPSOAR_LIVE_BASE_URL } : {},
    ...opts.llmSeed?.model ?? env.LOOPSOAR_LIVE_MODEL ? { model: opts.llmSeed?.model ?? env.LOOPSOAR_LIVE_MODEL } : {},
    ...opts.llmSeed?.apiKey ?? env.LOOPSOAR_LIVE_API_KEY ? { apiKey: opts.llmSeed?.apiKey ?? env.LOOPSOAR_LIVE_API_KEY } : {},
    ...opts.llmSeed?.format ? { format: opts.llmSeed.format } : {}
  });
  const injectedLlm = opts.llm;
  const llmInfo = () => {
    if (injectedLlm) return mobileLlmInfo("mock");
    const summary = settings.summary();
    if (summary.mode === "demo") {
      return {
        mode: "openai",
        configured: settings.isConfigured(),
        ...summary.model ? { model: summary.model } : {},
        ...summary.baseUrl ? { baseUrl: summary.baseUrl } : {}
      };
    }
    return {
      mode: summary.mode,
      configured: settings.isConfigured(),
      ...summary.model ? { model: summary.model } : {},
      ...summary.baseUrl ? { baseUrl: summary.baseUrl } : {}
    };
  };
  const runLog = new RunLogStore(dataDir);
  const sessionIds = runLog.sessionIds();
  const journals = sessionIds.map((sessionId) => ({
    sessionId,
    events: runLog.read(sessionId).events
  }));
  let loadedEvents = 0;
  for (const journal of journals) loadedEvents += journal.events.length;
  const capacity = opts.eventCapacity ?? Math.max(DEFAULT_EVENT_LOG_CAPACITY, loadedEvents + 512);
  const kernel = new EngineKernel({ log: new EventLog({ capacity, now }), now });
  const replay = journals.flatMap((journal) => journal.events.map((event) => ({ sessionId: journal.sessionId, event }))).sort((a, b) => a.event.seq - b.event.seq);
  for (const { sessionId, event } of replay) {
    kernel.log.append(event.type, sessionId, event.data, metaOf(event));
  }
  const recovery = recoverInterruptedRuns({ kernel, runLog, sessionIds });
  const journalViews = /* @__PURE__ */ new Map();
  for (const journal of journals) {
    journalViews.set(journal.sessionId, projectSession(journal.events));
  }
  for (const sessionId of sessionIds) runLog.reconcile(sessionId, kernel.log.since(0, sessionId));
  const detachRunLog = runLog.attach(kernel);
  const platform = createNodePlatform();
  const registry = new ToolRegistry();
  const shellRegistry = opts.shellRegistry ?? createShellProfileRegistry({ baseEnv: { ...process.env } });
  const languageRegistry = opts.languageRegistry ?? createLanguageRuntimeRegistry({ baseEnv: { ...process.env } });
  const spill = new HostSpillStore({ dataDir });
  const execEngine = new ExecEngine({ rootDir: workspaceRoot, shellRegistry, spill: spill.handler });
  registry.register(createOpsBashTool({ engine: execEngine }));
  registry.register(createOpsRunCodeTool({ engine: execEngine }));
  const memory = new HostMemory(dataDir);
  const skills = new SkillHost(dataDir, workspaceRoot);
  const soul = createSoulStore(dataDir);
  const sessionMeta = new SessionMetaStore(dataDir);
  const workspaces = new WorkspaceStore(workspaceRoot, dataDir);
  const todos = new TodoStore();
  const askBus = new AskBus({
    ...opts.askTimeoutMs !== void 0 ? { timeoutMs: opts.askTimeoutMs } : {},
    onRequest: (request) => broadcast({ type: "ask/request", request }),
    onResolved: (requestId) => broadcast({ type: "ask/resolved", requestId })
  });
  registerMobileTools({
    registry,
    workspaceRoot: () => workspaceRoot,
    memory,
    skills,
    todos,
    ask: askBus,
    searchEngine: () => settings.read().searchEngine,
    platform
  });
  for (const tool of opts.tools ?? []) registry.register(tool, { force: true });
  const sandbox = new SandboxManager({ workspaceRoot, paths: nodePathPort });
  sandbox.syncKnownTools(registry.list().map((tool) => tool.name));
  const useSystemTerminal = (opts.env ?? process.env).LOOPSOAR_TERMINAL === "system";
  const shellSessionFor = (cwd, env2, onOutput) => new ShellSession({
    rootDir: workspaceRoot,
    cwd,
    env: env2,
    onOutput,
    historyStore: {
      load: () => readHistoryFile(dataDir, "shell-history.json"),
      save: (lines) => writeHistoryFile(dataDir, "shell-history.json", lines)
    }
  });
  const shellTerminalManager = useSystemTerminal ? null : new ShellTerminalManager({
    rootDir: workspaceRoot,
    env: { ...process.env },
    createEngine: ({ cwd, env: env2, onOutput }) => {
      const session = shellSessionFor(cwd, env2, onOutput);
      return {
        run: async (line) => {
          const result = await session.feed(line);
          return { code: result.code ?? 0, ...result.exit ? { exit: true } : {} };
        },
        prompt: () => session.prompt(),
        cwd: () => session.cwd,
        complete: (line, cursor) => session.complete(line, cursor),
        dispose: () => session.dispose()
      };
    }
  });
  const terminalManager = new TerminalManager({ rootDir: workspaceRoot, registry: shellRegistry });
  const terminalBackend = asTerminalBackend(shellTerminalManager ?? terminalManager);
  const auth = new HostAuth(dataDir, {
    ...opts.pairingCode !== void 0 ? { pairingCode: opts.pairingCode } : {},
    ...opts.token !== void 0 ? { token: opts.token } : {}
  });
  let paired = opts.token !== void 0;
  const activeSessions = /* @__PURE__ */ new Set();
  const pendingApprovals = /* @__PURE__ */ new Map();
  const kernelSockets = /* @__PURE__ */ new Set();
  const terminalSockets = /* @__PURE__ */ new Set();
  function sendWs(socket, message) {
    if (socket.readyState !== import_websocket.default.OPEN) return;
    try {
      socket.send(JSON.stringify(message));
    } catch {
    }
  }
  const broadcast = (message) => {
    for (const socket of kernelSockets) sendWs(socket, message);
  };
  function turnsOf(sessionId) {
    const { events } = runLog.read(sessionId);
    const turns = /* @__PURE__ */ new Map();
    for (const event of events) {
      const turn = event.turn ?? 0;
      const entry = turns.get(turn) ?? {};
      if (event.type === "turn/start") {
        const userText = event.data?.userText;
        if (typeof userText === "string") entry.user = userText;
      } else if (event.type === "turn/end") {
        const finalText = event.data?.finalText;
        if (typeof finalText === "string" && finalText.length > 0) entry.assistant = finalText;
      }
      turns.set(turn, entry);
    }
    return [...turns.keys()].sort((a, b) => a - b).map((turn) => ({ turn, ...turns.get(turn) })).filter((entry) => entry.user !== void 0);
  }
  function historyOf(sessionId) {
    const out = [];
    for (const entry of turnsOf(sessionId)) {
      out.push({ role: "user", content: entry.user });
      out.push({
        role: "assistant",
        content: entry.assistant !== void 0 ? entry.assistant : "\uFF08\u4E0A\u4E00\u8F6E\u88AB\u4E2D\u6B62\uFF0C\u6CA1\u6709\u751F\u6210\u56DE\u590D\uFF09"
      });
    }
    return out;
  }
  const rulesCache = /* @__PURE__ */ new Map();
  function currentRules(root = workspaceRoot) {
    const stamp = Date.now();
    const hit2 = rulesCache.get(root);
    if (hit2 && stamp - hit2.at < 1500) return hit2.rules;
    const rules = loadRules(root);
    rulesCache.set(root, { at: stamp, rules });
    return rules;
  }
  function rootOf(sessionId) {
    if (!sessionId) return workspaceRoot;
    return workspaces.pathOf(sessionMeta.get(sessionId).workspaceId);
  }
  function contextWindowOf() {
    const current = settings.read();
    if (current.contextWindow) return current.contextWindow;
    const inferred = inferModelCapabilities(current.llm.model, { baseUrl: current.llm.baseUrl });
    return inferred.contextWindow ?? 32e3;
  }
  function maxOutputOf() {
    const current = settings.read();
    if (current.maxOutputTokens) return current.maxOutputTokens;
    const inferred = inferModelCapabilities(current.llm.model, { baseUrl: current.llm.baseUrl });
    return inferred.maxOutput;
  }
  const chat = new ChatService({
    ...injectedLlm ? { llm: injectedLlm } : {},
    // 惰性取客户端：设置页保存后下一轮就生效，不需要重启宿主。
    // sessionId 会渲染进 {{sessionId}} 这类模板头（OpenCode 要求每会话一个）。
    getLlm: (sessionId) => injectedLlm ?? settings.buildClient(sessionId),
    platform,
    registry,
    sandbox,
    kernel,
    permVoters: ["ui", "mobile"],
    permTimeoutMs: opts.permTimeoutMs ?? 3e5,
    resolveWorkspaceRoot: (sessionId) => rootOf(sessionId),
    getHistory: historyOf,
    spillToolResult: (input) => spill.toolResultSpill(input),
    // 规则：AGENTS.md 文本进提示词，同时编译成执行前守卫（与桌面同一套 core 实现）。
    getSystemRules: (sessionId) => currentRules(rootOf(sessionId)).prompt,
    guardToolCall: ({ toolName, args, kind, target, sessionId }) => {
      const sessionRoot = rootOf(sessionId);
      const rules = currentRules(sessionRoot);
      return guardToolCall(rules, {
        toolName,
        args,
        ...kind ? { kind } : {},
        ...target ? { target } : {},
        workspaceRoot: sessionRoot
      });
    },
    // 权限策略：设置页四档（read/write/terminal/network）；沙箱 L0–L5 仍在后面兜底。
    permissionPolicy: () => settings.read().permissions,
    getContextWindow: () => contextWindowOf(),
    ...settings.read().compressRatio ? { getContextCompressRatio: () => settings.read().compressRatio ?? 0.75 } : {},
    ...maxOutputOf() ? { getMaxOutputTokens: () => maxOutputOf() } : {},
    // 记忆召回 + 技能提示
    getMemoryFor: (text) => memory.promptFor(text),
    getSkillPrompt: (text) => skills.promptFor(text),
    // 器魂：设置可关；账本落本机（不与桌面共用，这是明确的产品决定，health 里也写明）。
    soulEnabled: () => settings.read().soulEnabled,
    getSoulGaps: () => soul.gaps(),
    getSoulPraxisLedger: () => soul.ledger(),
    setSoulPraxisLedger: (ledger) => soul.saveLedger(ledger),
    // 工具可见面：plan 模式只放只读类；build 模式全开（沙箱与权限仍逐次判定）。
    getToolAllowlist: (mode) => {
      if (mode !== "plan") return void 0;
      return registry.list().filter((tool) => planAllowed(categoryOfTool(tool.name, tool.permissions))).map((tool) => tool.name);
    },
    onPermissionRequest: (request) => {
      pendingApprovals.set(request.requestId, request);
      broadcast({ type: "approval/request", request });
    },
    onPermissionResolved: (requestId) => {
      pendingApprovals.delete(requestId);
      broadcast({ type: "approval/resolved", requestId });
    },
    onTurnComplete: ({ sessionId, result }) => {
      broadcast({ type: "session/updated", sessionId });
      todos.clear(sessionId);
      broadcast({ type: "todos/updated", sessionId, todos: [] });
      void result;
    }
  });
  const pairFailures = /* @__PURE__ */ new Map();
  const PAIR_MAX_FAILURES = 5;
  const PAIR_LOCK_MS = 5 * 60 * 1e3;
  function pairLocked(ip) {
    const entry = pairFailures.get(ip);
    if (!entry) return false;
    if (entry.until > Date.now()) return true;
    pairFailures.delete(ip);
    return false;
  }
  function notePairFailure(ip) {
    const entry = pairFailures.get(ip) ?? { count: 0, until: 0 };
    entry.count += 1;
    if (entry.count >= PAIR_MAX_FAILURES) {
      entry.count = 0;
      entry.until = Date.now() + PAIR_LOCK_MS;
    }
    pairFailures.set(ip, entry);
  }
  function titleFromEvents(events) {
    for (const event of events) {
      if (event.type !== "turn/start") continue;
      const text = event.data?.userText;
      if (typeof text !== "string") continue;
      const flat = text.replace(/\s+/g, " ").trim();
      if (flat.length === 0) continue;
      return flat.length > 24 ? flat.slice(0, 24) + "\u2026" : flat;
    }
    return "";
  }
  function summarizeSession(sessionId) {
    const { events } = runLog.read(sessionId);
    const view = events.length > 0 ? projectSession(events) : kernel.view(sessionId) ?? journalViews.get(sessionId);
    const meta = sessionMeta.get(sessionId);
    const last = events.length > 0 ? events[events.length - 1] : void 0;
    const userTurns = events.filter((event) => event.type === "turn/start").length;
    return {
      sessionId,
      turn: view?.turn ?? 0,
      status: view?.status ?? "idle",
      lastSeq: view?.lastSeq ?? 0,
      title: meta.title && meta.title.trim() || titleFromEvents(events) || "\u65B0\u4F1A\u8BDD",
      updatedAt: meta.updatedAt ?? last?.ts ?? 0,
      messageCount: userTurns,
      workspaceId: meta.workspaceId ?? DEFAULT_WORKSPACE_ID2
    };
  }
  function allSessionIds() {
    const ids = /* @__PURE__ */ new Set([...runLog.sessionIds(), ...kernel.list()]);
    return [...ids].filter((id) => !sessionMeta.get(id).deletedAt);
  }
  const httpServer = (0, import_node_http2.createServer)((req, res) => {
    void handleHttp(req, res).catch((err) => {
      const statusCode = err?.statusCode;
      if (!res.headersSent) {
        sendJson(res, typeof statusCode === "number" ? statusCode : 500, {
          error: err instanceof Error ? err.message : "\u5185\u90E8\u9519\u8BEF"
        });
      } else {
        res.end();
      }
    });
  });
  function requireToken(req) {
    const token = bearerFrom(req.headers.authorization);
    return auth.verify(token);
  }
  function health() {
    const summary = settings.summary();
    return {
      ok: true,
      service: MOBILE_HOST_SERVICE,
      protocol: MOBILE_HOST_PROTOCOL_VERSION,
      instanceId,
      bootedAt,
      // P2-5.4：配对需求是真实状态，不是硬编码 true（注入了固定 token 时前端不该显示配对页）。
      pairRequired: opts.token === void 0,
      paired,
      sessions: allSessionIds().length,
      eventCapacity: capacity,
      llm: llmInfo(),
      soul: {
        enabled: settings.read().soulEnabled,
        reason: settings.read().soulEnabled ? "\u5668\u9B42\u5DF2\u5F00\u542F\uFF1B\u8D26\u672C\u5728\u672C\u673A\u72EC\u7ACB\u79EF\u7D2F\uFF08\u4E0D\u4E0E\u684C\u9762\u5171\u7528\uFF09" : "\u5DF2\u5728\u8BBE\u7F6E\u91CC\u5173\u95ED\uFF1B\u5DE5\u5177\u9762\u4E0D\u518D\u6309\u610F\u5411\u6536\u7A84"
      },
      workspace: workspaceRoot,
      dataDir,
      tools: registry.list().length,
      version: MOBILE_HOST_APP_VERSION,
      settings: summary
    };
  }
  async function handleHttp(req, res) {
    const method = req.method ?? "GET";
    let url;
    try {
      url = new URL(req.url ?? "/", "http://localhost");
    } catch {
      sendJson(res, 400, { error: "\u8BF7\u6C42\u5730\u5740\u4E0D\u5408\u6CD5" });
      return;
    }
    const pathname = url.pathname;
    if (pathname === "/api/health") {
      if (method !== "GET") {
        sendJson(res, 405, { error: "\u65B9\u6CD5\u4E0D\u5141\u8BB8" });
        return;
      }
      sendJson(res, 200, health());
      return;
    }
    if (pathname === "/api/pair") {
      if (method !== "POST") {
        sendJson(res, 405, { error: "\u65B9\u6CD5\u4E0D\u5141\u8BB8" });
        return;
      }
      const ip = req.socket.remoteAddress ?? "unknown";
      if (pairLocked(ip)) {
        sendJson(res, 429, { error: "\u914D\u5BF9\u5931\u8D25\u6B21\u6570\u8FC7\u591A\uFF0C\u8BF7 5 \u5206\u949F\u540E\u518D\u8BD5" });
        return;
      }
      const body = await readJsonBody(req);
      const code = typeof body.code === "string" ? body.code : "";
      const token = auth.pair(code);
      if (!token) {
        notePairFailure(ip);
        sendJson(res, 401, { error: "\u914D\u5BF9\u7801\u65E0\u6548" });
        return;
      }
      paired = true;
      sendJson(res, 200, { token });
      return;
    }
    if (pathname.startsWith("/api/")) {
      const queryToken = pathname === "/api/browse" || pathname === "/api/browse/search" ? url.searchParams.get("token") : null;
      if (!requireToken(req) && !(queryToken !== null && auth.verify(queryToken))) {
        sendJson(res, 401, { error: "\u672A\u6388\u6743" });
        return;
      }
      await handleApi(req, res, url, method);
      return;
    }
    if (serveStatic(req, res, opts.staticDir ? import_node_path22.default.resolve(opts.staticDir) : void 0)) return;
    sendJson(res, 404, { error: "\u672A\u627E\u5230\u8BE5\u8D44\u6E90" });
  }
  async function handleApi(req, res, url, method) {
    const pathname = url.pathname;
    if (pathname === "/api/health") {
      sendJson(res, 200, health());
      return;
    }
    if (pathname === "/api/events") {
      if (method !== "GET") {
        sendJson(res, 405, { error: "\u65B9\u6CD5\u4E0D\u5141\u8BB8" });
        return;
      }
      const sessionId = validSessionId(url.searchParams.get("sessionId"));
      if (!sessionId) {
        sendJson(res, 400, { error: "sessionId \u7F3A\u5931\u6216\u4E0D\u5408\u6CD5" });
        return;
      }
      const cursor = parseCursor(url.searchParams.get("cursor"));
      const rawLimit = Number(url.searchParams.get("limit") ?? MOBILE_HOST_EVENT_PAGE_DEFAULT);
      const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(1, Math.floor(rawLimit)), MOBILE_HOST_EVENT_PAGE_MAX) : MOBILE_HOST_EVENT_PAGE_DEFAULT;
      const events = kernel.log.since(cursor, sessionId).slice(0, limit);
      const response = {
        events,
        cursor: events.length > 0 ? events[events.length - 1].seq : cursor,
        lastSeq: kernel.log.lastSeq(),
        needsResync: kernel.log.gapFor(cursor) || cursor > kernel.log.lastSeq(),
        retainedFrom: kernel.log.retainedFrom(),
        instanceId
      };
      sendJson(res, 200, response);
      return;
    }
    if (pathname === "/api/view") {
      if (method !== "GET") {
        sendJson(res, 405, { error: "\u65B9\u6CD5\u4E0D\u5141\u8BB8" });
        return;
      }
      const sessionId = validSessionId(url.searchParams.get("sessionId"));
      if (!sessionId) {
        sendJson(res, 400, { error: "sessionId \u7F3A\u5931\u6216\u4E0D\u5408\u6CD5" });
        return;
      }
      let view = null;
      try {
        const { events } = runLog.read(sessionId);
        if (events.length > 0) view = projectSession(events);
      } catch {
        view = null;
      }
      view = view ?? kernel.view(sessionId) ?? journalViews.get(sessionId) ?? null;
      const turns = view ? turnsOf(sessionId).map((entry) => ({
        turn: entry.turn,
        user: entry.user,
        assistant: entry.assistant ?? ""
      })) : [];
      const response = view ? { ok: true, view, turns } : { ok: false, view: null, reason: "\u4F1A\u8BDD\u5C1A\u672A\u5728\u5185\u6838\u4E2D\u521B\u5EFA" };
      sendJson(res, 200, response);
      return;
    }
    if (pathname === "/api/runtimes") {
      if (method !== "GET") {
        sendJson(res, 405, { error: "\u65B9\u6CD5\u4E0D\u5141\u8BB8" });
        return;
      }
      const response = { runtimes: await languageRegistry.detectAll() };
      sendJson(res, 200, response);
      return;
    }
    if (pathname === "/api/sessions") {
      if (method !== "GET") {
        sendJson(res, 405, { error: "\u65B9\u6CD5\u4E0D\u5141\u8BB8" });
        return;
      }
      const sessions = allSessionIds().map((sessionId) => summarizeSession(sessionId)).sort((a, b) => b.updatedAt - a.updatedAt);
      const response = { sessions };
      sendJson(res, 200, response);
      return;
    }
    if (await handleModelProbeRoutes({
      pathname,
      method,
      readBody: async () => await readJsonBody(req),
      sendJson,
      res
    })) {
      return;
    }
    if (pathname === "/api/workspaces") {
      if (method !== "GET") {
        sendJson(res, 405, { error: "\u65B9\u6CD5\u4E0D\u5141\u8BB8" });
        return;
      }
      const counts = /* @__PURE__ */ new Map();
      for (const sessionId of allSessionIds()) {
        const id = sessionMeta.get(sessionId).workspaceId ?? DEFAULT_WORKSPACE_ID2;
        counts.set(id, (counts.get(id) ?? 0) + 1);
      }
      const response = {
        workspaces: workspaces.list().map((item) => ({
          ...item,
          sessionCount: counts.get(item.id) ?? 0
        }))
      };
      sendJson(res, 200, response);
      return;
    }
    if (pathname === "/api/workspace/create") {
      if (method !== "POST") {
        sendJson(res, 405, { error: "\u65B9\u6CD5\u4E0D\u5141\u8BB8" });
        return;
      }
      const body = await readJsonBody(req);
      const name = asString(body.name);
      if (!name) {
        sendJson(res, 400, { error: "\u7F3A\u5C11 name" });
        return;
      }
      const created = workspaces.create(name);
      sendJson(res, 200, { ok: true, workspace: { ...created, sessionCount: 0 } });
      return;
    }
    if (pathname === "/api/workspace/add") {
      if (method !== "POST") {
        sendJson(res, 405, { error: "\u65B9\u6CD5\u4E0D\u5141\u8BB8" });
        return;
      }
      const body = await readJsonBody(req);
      const target = asString(body.path);
      if (!target) {
        sendJson(res, 400, { error: "\u7F3A\u5C11 path" });
        return;
      }
      try {
        const added = workspaces.add(target);
        sendJson(res, 200, { ok: true, workspace: { ...added, sessionCount: 0 } });
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : "\u767B\u8BB0\u5DE5\u4F5C\u533A\u5931\u8D25" });
      }
      return;
    }
    if (pathname === "/api/session/delete") {
      if (method !== "POST") {
        sendJson(res, 405, { error: "\u65B9\u6CD5\u4E0D\u5141\u8BB8" });
        return;
      }
      const body = await readJsonBody(req);
      const sessionId = validSessionId(body.sessionId);
      if (!sessionId) {
        sendJson(res, 400, { error: "sessionId \u7F3A\u5931\u6216\u4E0D\u5408\u6CD5" });
        return;
      }
      if (activeSessions.has(sessionId)) {
        sendJson(res, 409, { error: "\u8BE5\u4F1A\u8BDD\u6B63\u5728\u751F\u6210\u56DE\u590D\uFF0C\u8BF7\u5148\u505C\u6B62" });
        return;
      }
      sessionMeta.markDeleted(sessionId);
      runLog.drop(sessionId);
      todos.clear(sessionId);
      broadcast({ type: "session/updated", sessionId });
      sendJson(res, 200, { ok: true, sessionId });
      return;
    }
    if (pathname === "/api/session/rename") {
      if (method !== "POST") {
        sendJson(res, 405, { error: "\u65B9\u6CD5\u4E0D\u5141\u8BB8" });
        return;
      }
      const body = await readJsonBody(req);
      const sessionId = validSessionId(body.sessionId);
      const title = typeof body.title === "string" ? body.title.trim().slice(0, 80) : "";
      if (!sessionId) {
        sendJson(res, 400, { error: "sessionId \u7F3A\u5931\u6216\u4E0D\u5408\u6CD5" });
        return;
      }
      sessionMeta.patch(sessionId, { title, updatedAt: Date.now() });
      broadcast({ type: "session/updated", sessionId });
      sendJson(res, 200, { ok: true, sessionId, title });
      return;
    }
    if (pathname === "/api/chat/send") {
      if (method !== "POST") {
        sendJson(res, 405, { error: "\u65B9\u6CD5\u4E0D\u5141\u8BB8" });
        return;
      }
      const body = await readJsonBody(req);
      const message = asString(body.message);
      if (!message) {
        sendJson(res, 400, { error: "\u7F3A\u5C11 message" });
        return;
      }
      const requested = validSessionId(body.sessionId);
      if (body.sessionId !== void 0 && requested === void 0) {
        sendJson(res, 400, { error: "sessionId \u4E0D\u5408\u6CD5" });
        return;
      }
      const mode = body.mode === "plan" ? "plan" : "build";
      const sessionId = requested ?? "mobile-" + now().toString(36) + "-" + (0, import_node_crypto4.randomBytes)(3).toString("hex");
      if (activeSessions.has(sessionId)) {
        sendJson(res, 409, { error: "\u8BE5\u4F1A\u8BDD\u5DF2\u6709\u56DE\u590D\u6B63\u5728\u751F\u6210\uFF0C\u8BF7\u5148\u505C\u6B62\u6216\u7B49\u5F85\u672C\u8F6E\u7ED3\u675F" });
        return;
      }
      activeSessions.add(sessionId);
      const requestedWorkspace = typeof body.workspaceId === "string" ? body.workspaceId.trim() : "";
      const patch = { updatedAt: Date.now() };
      if (!requested && requestedWorkspace) patch.workspaceId = requestedWorkspace;
      sessionMeta.patch(sessionId, patch);
      let stream;
      try {
        const effort = typeof body.reasoningEffort === "string" && body.reasoningEffort.trim() ? body.reasoningEffort.trim() : void 0;
        stream = chat.stream({ message, sessionId, mode, ...effort ? { reasoningEffort: effort } : {} });
      } catch (err) {
        activeSessions.delete(sessionId);
        sendJson(res, 500, { error: err instanceof Error ? err.message : "\u542F\u52A8\u5BF9\u8BDD\u5931\u8D25" });
        return;
      }
      const turn = kernel.view(sessionId)?.turn ?? 0;
      broadcast({ type: "session/updated", sessionId });
      void stream.catch((err) => {
        try {
          kernel.log.append("error", sessionId, { message: err instanceof Error ? err.message : String(err) });
        } catch {
        }
      }).finally(() => {
        activeSessions.delete(sessionId);
        sessionMeta.patch(sessionId, { updatedAt: Date.now() });
        broadcast({ type: "session/updated", sessionId });
      });
      sendJson(res, 202, { accepted: true, sessionId, turn });
      return;
    }
    if (pathname === "/api/chat/stop") {
      if (method !== "POST") {
        sendJson(res, 405, { error: "\u65B9\u6CD5\u4E0D\u5141\u8BB8" });
        return;
      }
      const body = await readJsonBody(req);
      const sessionId = validSessionId(body.sessionId);
      if (!sessionId) {
        sendJson(res, 400, { error: "\u7F3A\u5C11 sessionId \u6216\u683C\u5F0F\u4E0D\u5408\u6CD5" });
        return;
      }
      sendJson(res, 200, { stopped: chat.stop(sessionId) });
      return;
    }
    if (pathname === "/api/approvals/respond") {
      if (method !== "POST") {
        sendJson(res, 405, { error: "\u65B9\u6CD5\u4E0D\u5141\u8BB8" });
        return;
      }
      const body = await readJsonBody(req);
      const requestId = asString(body.requestId);
      const choice = body.choice;
      if (!requestId || choice !== "allow-once" && choice !== "allow-session" && choice !== "deny") {
        sendJson(res, 400, { error: "requestId \u6216 choice \u4E0D\u5408\u6CD5" });
        return;
      }
      const resolved = chat.resolvePermission(requestId, choice, asString(body.customReason), "mobile");
      sendJson(res, 200, { ok: true, resolved, requestId });
      return;
    }
    if (pathname === "/api/ask/respond") {
      if (method !== "POST") {
        sendJson(res, 405, { error: "\u65B9\u6CD5\u4E0D\u5141\u8BB8" });
        return;
      }
      const body = await readJsonBody(req);
      const requestId = asString(body.requestId);
      if (!requestId) {
        sendJson(res, 400, { error: "\u7F3A\u5C11 requestId" });
        return;
      }
      const result = askBus.respond(requestId, asString(body.answer), body.skipped === true);
      sendJson(res, 200, result);
      return;
    }
    if (pathname === "/api/todos") {
      if (method !== "GET") {
        sendJson(res, 405, { error: "\u65B9\u6CD5\u4E0D\u5141\u8BB8" });
        return;
      }
      const sessionId = validSessionId(url.searchParams.get("sessionId"));
      const response = { todos: sessionId ? todos.list(sessionId) : [] };
      sendJson(res, 200, response);
      return;
    }
    if (pathname === "/api/settings") {
      if (method === "GET") {
        const response = { settings: settings.toPublic(workspaceRoot) };
        sendJson(res, 200, response);
        return;
      }
      if (method === "PUT") {
        const body = await readJsonBody(req);
        try {
          settings.patch(body);
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : "\u8BBE\u7F6E\u4E0D\u5408\u6CD5" });
          return;
        }
        broadcast({ type: "settings/updated" });
        const response = { settings: settings.toPublic(workspaceRoot) };
        sendJson(res, 200, { ok: true, ...response });
        return;
      }
      sendJson(res, 405, { error: "\u65B9\u6CD5\u4E0D\u5141\u8BB8" });
      return;
    }
    if (pathname === "/api/settings/test") {
      if (method !== "POST") {
        sendJson(res, 405, { error: "\u65B9\u6CD5\u4E0D\u5141\u8BB8" });
        return;
      }
      const body = await readJsonBody(req);
      const result = await testConnection(
        {
          ...typeof body.baseUrl === "string" ? { baseUrl: body.baseUrl } : {},
          ...typeof body.model === "string" ? { model: body.model } : {},
          ...typeof body.apiKey === "string" ? { apiKey: body.apiKey } : {},
          ...body.apiFormat === "auto" || body.apiFormat === "openai" || body.apiFormat === "anthropic" ? { apiFormat: body.apiFormat } : {}
        },
        settings
      );
      sendJson(res, 200, result);
      return;
    }
    if (pathname === "/api/tools") {
      if (method !== "GET") {
        sendJson(res, 405, { error: "\u65B9\u6CD5\u4E0D\u5141\u8BB8" });
        return;
      }
      const tools = registry.list().map((tool) => ({
        name: tool.name,
        description: tool.description,
        category: categoryOfTool(tool.name, tool.permissions)
      }));
      const response = { tools };
      sendJson(res, 200, response);
      return;
    }
    if (pathname === "/api/skills") {
      if (method !== "GET") {
        sendJson(res, 405, { error: "\u65B9\u6CD5\u4E0D\u5141\u8BB8" });
        return;
      }
      const response = {
        skills: skills.list().map((entry) => ({
          name: entry.name,
          description: entry.description,
          source: entry.source,
          path: entry.path
        }))
      };
      sendJson(res, 200, response);
      return;
    }
    if (pathname === "/api/skill") {
      if (method !== "GET") {
        sendJson(res, 405, { error: "\u65B9\u6CD5\u4E0D\u5141\u8BB8" });
        return;
      }
      const name = url.searchParams.get("name") ?? "";
      const entry = skills.get(name);
      if (!entry) {
        sendJson(res, 404, { error: "\u6CA1\u6709\u8FD9\u4E2A\u6280\u80FD\uFF1A" + name });
        return;
      }
      const response = { name: entry.name, content: entry.body };
      sendJson(res, 200, response);
      return;
    }
    if (pathname === "/api/memory") {
      if (method === "GET") {
        const query = url.searchParams.get("query") ?? void 0;
        const limit = Number(url.searchParams.get("limit") ?? 50);
        const response = {
          items: memory.list(query, Number.isFinite(limit) ? Math.min(200, Math.max(1, limit)) : 50)
        };
        sendJson(res, 200, response);
        return;
      }
      if (method === "POST") {
        const body = await readJsonBody(req);
        const text = typeof body.text === "string" ? body.text.trim() : "";
        if (text.length === 0) {
          sendJson(res, 400, { error: "\u7F3A\u5C11 text" });
          return;
        }
        const tags = Array.isArray(body.tags) ? body.tags.filter((tag) => typeof tag === "string") : [];
        const added = memory.add(text, { tags, source: "user" });
        memory.flush();
        sendJson(res, 200, { ok: true, added: added.length });
        return;
      }
      if (method === "DELETE") {
        const id = url.searchParams.get("id") ?? "";
        sendJson(res, 200, { ok: memory.remove(id), id });
        return;
      }
      sendJson(res, 405, { error: "\u65B9\u6CD5\u4E0D\u5141\u8BB8" });
      return;
    }
    if (pathname === "/api/fs/list") {
      if (method !== "GET") {
        sendJson(res, 405, { error: "\u65B9\u6CD5\u4E0D\u5141\u8BB8" });
        return;
      }
      const relative = url.searchParams.get("path") ?? "";
      const target = import_node_path22.default.resolve(workspaceRoot, relative);
      if (target !== workspaceRoot && !target.startsWith(workspaceRoot + import_node_path22.default.sep)) {
        sendJson(res, 400, { error: "\u8DEF\u5F84\u8D8A\u754C\uFF1A\u53EA\u80FD\u6D4F\u89C8\u5DE5\u4F5C\u533A" });
        return;
      }
      try {
        const entries = import_node_fs20.default.readdirSync(target, { withFileTypes: true }).map((entry) => {
          const full = import_node_path22.default.join(target, entry.name);
          let size = 0;
          let modified = 0;
          try {
            const stat2 = import_node_fs20.default.statSync(full);
            size = stat2.size;
            modified = stat2.mtimeMs;
          } catch {
          }
          return {
            name: entry.name,
            path: import_node_path22.default.relative(workspaceRoot, full).split(import_node_path22.default.sep).join("/"),
            kind: entry.isDirectory() ? "dir" : "file",
            size,
            modified
          };
        }).sort((a, b) => a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "dir" ? -1 : 1);
        const response = { path: import_node_path22.default.relative(workspaceRoot, target).split(import_node_path22.default.sep).join("/"), entries };
        sendJson(res, 200, response);
      } catch (err) {
        sendJson(res, 400, { error: "\u5217\u76EE\u5F55\u5931\u8D25\uFF1A" + (err instanceof Error ? err.message : String(err)) });
      }
      return;
    }
    if (pathname === "/api/fs/read") {
      if (method !== "GET") {
        sendJson(res, 405, { error: "\u65B9\u6CD5\u4E0D\u5141\u8BB8" });
        return;
      }
      const relative = url.searchParams.get("path") ?? "";
      const target = import_node_path22.default.resolve(workspaceRoot, relative);
      if (target !== workspaceRoot && !target.startsWith(workspaceRoot + import_node_path22.default.sep)) {
        sendJson(res, 400, { error: "\u8DEF\u5F84\u8D8A\u754C\uFF1A\u53EA\u80FD\u6D4F\u89C8\u5DE5\u4F5C\u533A" });
        return;
      }
      try {
        const stat2 = import_node_fs20.default.statSync(target);
        if (stat2.isDirectory()) {
          sendJson(res, 400, { error: "\u8FD9\u662F\u76EE\u5F55\uFF0C\u4E0D\u662F\u6587\u4EF6" });
          return;
        }
        const limit = 256 * 1024;
        const buffer = import_node_fs20.default.readFileSync(target);
        const slice = buffer.subarray(0, limit);
        if (slice.includes(0)) {
          sendJson(res, 200, { error: "\u4E8C\u8FDB\u5236\u6587\u4EF6\uFF0C\u6682\u4E0D\u652F\u6301\u9884\u89C8", path: relative });
          return;
        }
        const response = {
          path: relative,
          text: slice.toString("utf8"),
          bytes: buffer.length,
          truncated: buffer.length > limit
        };
        sendJson(res, 200, response);
      } catch (err) {
        sendJson(res, 404, { error: "\u8BFB\u53D6\u5931\u8D25\uFF1A" + (err instanceof Error ? err.message : String(err)) });
      }
      return;
    }
    if (await handleBrowseRoutes(
      {
        pathname,
        method,
        url,
        platform,
        getSearchEngine: () => settings.read().searchEngine,
        browseFetch,
        searchUrlFor,
        browseHeaders,
        extractHtmlTitle,
        extractHtmlText,
        sendJson
      },
      res
    )) {
      return;
    }
    sendJson(res, 404, { error: "\u672A\u627E\u5230\u8BE5\u63A5\u53E3" });
  }
  const wsServer = new import_websocket_server.default({ noServer: true, maxPayload: 8 * 1024 * 1024 });
  installKernelUpgrade(
    {
      wsServer,
      auth,
      kernelWsPath: KERNEL_WS_PATH,
      terminalWsPath: TERMINAL_WS_PATH,
      bearerFrom,
      validSessionId,
      parseCursor,
      rawToString: rawToString2,
      now,
      sendWs,
      attachKernel: attachKernelSocket,
      attachTerminal: (ws, sessionId) => attachTerminalSocket(ws, terminalBackend, {
        ...sessionId ? { sessionId } : {},
        profiles: shellRegistry
      }),
      onTerminalOpen: (ws) => terminalSockets.add(ws),
      onTerminalClose: (ws) => terminalSockets.delete(ws)
    },
    httpServer
  );
  function attachKernelSocket(ws, initialSessionId, initialCursor) {
    kernelSockets.add(ws);
    let sessionId = initialSessionId;
    let cursor = initialCursor;
    const transport = new WsKernelTransport(ws);
    let attachment = attachTransport(kernel.log, transport, {
      cursor,
      ...sessionId ? { sessionId } : {},
      flushMs: MOBILE_HOST_WS_FLUSH_MS,
      maxBatch: MOBILE_HOST_WS_MAX_BATCH
    });
    const sendHello = () => {
      sendWs(ws, {
        type: "hello",
        protocol: MOBILE_HOST_PROTOCOL_VERSION,
        instanceId,
        sessionId: sessionId ?? null,
        cursor,
        lastSeq: kernel.log.lastSeq(),
        retainedFrom: kernel.log.retainedFrom(),
        needsResync: kernel.log.gapFor(cursor),
        llm: llmInfo()
      });
    };
    sendHello();
    for (const request of pendingApprovals.values()) sendWs(ws, { type: "approval/request", request });
    for (const request of askBus.pendingRequests()) sendWs(ws, { type: "ask/request", request });
    if (sessionId) sendWs(ws, { type: "todos/updated", sessionId, todos: todos.list(sessionId) });
    const onMessage = (raw) => {
      let message;
      try {
        message = JSON.parse(rawToString2(raw));
      } catch {
        sendWs(ws, { type: "error", message: "\u6D88\u606F\u4E0D\u662F\u5408\u6CD5 JSON" });
        return;
      }
      if (!message || typeof message !== "object" || typeof message.type !== "string") {
        sendWs(ws, { type: "error", message: "\u6D88\u606F\u7F3A\u5C11 type" });
        return;
      }
      if (message.type === "ping") {
        sendWs(ws, { type: "pong", ts: now() });
        return;
      }
      if (message.type === "subscribe") {
        const rawNext = message.sessionId;
        const nextSession = rawNext === void 0 ? void 0 : validSessionId(rawNext);
        if (rawNext !== void 0 && !nextSession) {
          sendWs(ws, { type: "error", message: "sessionId \u4E0D\u5408\u6CD5" });
          return;
        }
        attachment.detach();
        sessionId = nextSession;
        cursor = parseCursor(
          typeof message.cursor === "number" ? String(message.cursor) : null
        );
        attachment = attachTransport(kernel.log, transport, {
          cursor,
          ...sessionId ? { sessionId } : {},
          flushMs: MOBILE_HOST_WS_FLUSH_MS,
          maxBatch: MOBILE_HOST_WS_MAX_BATCH
        });
        sendHello();
        if (sessionId) sendWs(ws, { type: "todos/updated", sessionId, todos: todos.list(sessionId) });
        return;
      }
      if (message.type === "approval/respond") {
        const choice = message.choice;
        if (choice !== "allow-once" && choice !== "allow-session" && choice !== "deny") {
          sendWs(ws, { type: "error", message: "choice \u4E0D\u5408\u6CD5" });
          return;
        }
        const resolved = chat.resolvePermission(
          message.requestId,
          choice,
          asString(message.customReason),
          "mobile"
        );
        sendWs(ws, { type: "approval/result", requestId: message.requestId, resolved });
        return;
      }
      if (message.type === "ask/respond") {
        const result = askBus.respond(
          message.requestId,
          asString(message.answer),
          message.skipped === true
        );
        sendWs(ws, { type: "ask/resolved", requestId: message.requestId });
        if (!result.ok) sendWs(ws, { type: "error", message: "\u8BE5\u8BE2\u95EE\u5DF2\u88AB\u5904\u7406\u6216\u5DF2\u8D85\u65F6" });
        return;
      }
      sendWs(ws, { type: "error", message: "\u672A\u77E5\u6D88\u606F\u7C7B\u578B" });
    };
    ws.on("message", onMessage);
    ws.on("close", () => {
      kernelSockets.delete(ws);
      attachment.detach();
    });
    ws.on("error", () => {
      kernelSockets.delete(ws);
      attachment.detach();
    });
  }
  function addressOf() {
    const addr = httpServer.address();
    if (!addr || typeof addr === "string") return null;
    const info = addr;
    const displayHost = info.address === "0.0.0.0" || info.address === "::" ? "127.0.0.1" : info.address;
    return { port: info.port, host: info.address, url: "http://" + displayHost + ":" + info.port };
  }
  const host = {
    httpServer,
    wsServer,
    kernel,
    chat,
    runLog,
    terminalBackend,
    terminalManager,
    languageRegistry,
    registry,
    sandbox,
    auth,
    settings,
    memory,
    instanceId,
    bootedAt,
    llmInfo: llmInfo(),
    recovery,
    workspaceRoot,
    dataDir,
    address: addressOf,
    listen: (overrides = {}) => new Promise((resolve, reject) => {
      const port = overrides.port ?? opts.port ?? MOBILE_HOST_DEFAULT_PORT;
      const bindHost = overrides.host ?? opts.host ?? "0.0.0.0";
      const onError = (err) => {
        httpServer.off("listening", onListening);
        reject(err instanceof Error ? err : new Error(String(err)));
      };
      const onListening = () => {
        httpServer.off("error", onError);
        const address = addressOf();
        if (!address) {
          reject(new Error("\u76D1\u542C\u6210\u529F\u4F46\u62FF\u4E0D\u5230\u5730\u5740"));
          return;
        }
        resolve(address);
      };
      httpServer.once("error", onError);
      httpServer.once("listening", onListening);
      httpServer.listen(port, bindHost);
    }),
    close: async () => {
      detachRunLog();
      memory.flush();
      askBus.dispose();
      for (const sessionId of [...activeSessions]) {
        try {
          chat.stop(sessionId);
        } catch {
        }
      }
      for (const ws of kernelSockets) {
        try {
          ws.terminate();
        } catch {
        }
      }
      for (const ws of terminalSockets) {
        try {
          ws.terminate();
        } catch {
        }
      }
      kernelSockets.clear();
      terminalSockets.clear();
      terminalManager.dispose();
      shellTerminalManager?.dispose();
      await new Promise((resolve) => wsServer.close(() => resolve()));
      httpServer.closeAllConnections?.();
      await new Promise((resolve) => httpServer.close(() => resolve()));
    }
  };
  return host;
}

// packages/mobile-host/src/banner.ts
function formatMobileHostBanner(host, address) {
  return [
    "Loopsoar \u79FB\u52A8\u7AEF\u5BBF\u4E3B\u5DF2\u542F\u52A8",
    "  " + address.url,
    "  \u6570\u636E\u76EE\u5F55 " + host.dataDir,
    "  \u5DE5\u4F5C\u533A " + host.workspaceRoot,
    "  \u5DE5\u5177 " + host.registry.list().length + " \u4E2A",
    "  \u914D\u5BF9\u7801 " + host.auth.code + "\uFF08\u5355\u6B21\u6709\u6548\uFF0C\u914D\u5BF9\u540E\u5931\u6548\uFF09",
    "  " + describeMobileLlm(host.llmInfo)
  ].join("\n");
}

// packages/mobile-host/src/cli.ts
var VALUE_FLAGS = {
  "--port": "port",
  "-p": "port",
  "--host": "host",
  "--data-dir": "dataDir",
  "--workspace": "workspaceRoot",
  "--static-dir": "staticDir",
  "--pairing-code": "pairingCode",
  "--token": "token",
  "--perm-timeout-ms": "permTimeoutMs",
  "--llm-base": "llmBase",
  "--llm-model": "llmModel",
  "--llm-key": "llmKey",
  "--llm-format": "llmFormat"
};
function parseCliArgs(argv) {
  const flags = { help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      flags.help = true;
      continue;
    }
    const eq = arg.indexOf("=");
    const name = eq >= 0 ? arg.slice(0, eq) : arg;
    const key = VALUE_FLAGS[name];
    if (!key) continue;
    const value = eq >= 0 ? arg.slice(eq + 1) : argv[i + 1];
    if (value === void 0) continue;
    if (eq < 0) i += 1;
    if (key === "port" || key === "permTimeoutMs") {
      const parsed = Number(value);
      if (Number.isFinite(parsed) && parsed >= 0) flags[key] = Math.floor(parsed);
    } else if (key === "llmFormat") {
      if (value === "openai" || value === "anthropic" || value === "auto") flags.llmFormat = value;
    } else {
      flags[key] = value;
    }
  }
  return flags;
}
var USAGE = [
  "Loopsoar \u79FB\u52A8\u7AEF\u5BBF\u4E3B",
  "",
  "\u53C2\u6570\uFF1A",
  "  --port=<port>              \u76D1\u542C\u7AEF\u53E3\uFF08\u9ED8\u8BA4 8787\uFF1B0 = \u968F\u673A\uFF09",
  "  --host=<addr>              \u76D1\u542C\u5730\u5740\uFF08\u9ED8\u8BA4 0.0.0.0\uFF09",
  "  --data-dir=<dir>           \u6570\u636E\u76EE\u5F55\uFF08\u9ED8\u8BA4 ./.loopsoar/mobile-host\uFF09",
  "  --workspace=<dir>          Agent \u5DE5\u4F5C\u533A\uFF08\u9ED8\u8BA4\u5F53\u524D\u76EE\u5F55\uFF09",
  "  --static-dir=<dir>         mobile-ui \u6784\u5EFA\u4EA7\u7269\u76EE\u5F55\uFF08\u53EF\u9009\uFF09",
  "  --pairing-code=<6\u4F4D\u6570\u5B57>   \u56FA\u5B9A\u914D\u5BF9\u7801\uFF08\u9ED8\u8BA4\u968F\u673A\u751F\u6210\uFF09",
  "  --token=<token>            \u56FA\u5B9A\u8BBF\u95EE\u4EE4\u724C\uFF08\u539F\u751F\u58F3\u81EA\u52A8\u914D\u5BF9\u7528\uFF1B\u8DF3\u8FC7\u914D\u5BF9\u9875\uFF09",
  "  --perm-timeout-ms=<ms>     \u5BA1\u6279\u8D85\u65F6\uFF08\u9ED8\u8BA4 300000\uFF0C\u8D85\u65F6=\u62D2\u7EDD\uFF09",
  "  --llm-base=<url>           \u6A21\u578B\u7AEF\u70B9\uFF08\u5199\u5165\u8BBE\u7F6E\uFF0C\u7F3A\u7701\u8BFB\u73AF\u5883\u53D8\u91CF\uFF09",
  "  --llm-model=<name>         \u6A21\u578B\u540D",
  "  --llm-key=<key>            API Key\uFF08\u53EA\u5199\u8FDB\u672C\u673A settings.json\uFF0C\u4E0D\u6253\u5370\uFF09",
  "  --llm-format=auto|openai|anthropic",
  "",
  "\u73AF\u5883\u53D8\u91CF\uFF1ALOOPSOAR_LIVE_BASE_URL / LOOPSOAR_LIVE_MODEL / LOOPSOAR_LIVE_API_KEY"
].join("\n");
async function main() {
  const flags = parseCliArgs(process.argv.slice(2));
  if (flags.help) {
    console.log(USAGE);
    return;
  }
  const options = {
    env: process.env,
    ...flags.port !== void 0 ? { port: flags.port } : {},
    ...flags.host !== void 0 ? { host: flags.host } : {},
    ...flags.dataDir !== void 0 ? { dataDir: flags.dataDir } : {},
    ...flags.workspaceRoot !== void 0 ? { workspaceRoot: flags.workspaceRoot } : {},
    ...flags.staticDir !== void 0 ? { staticDir: flags.staticDir } : {},
    ...flags.pairingCode !== void 0 ? { pairingCode: flags.pairingCode } : {},
    ...flags.token !== void 0 ? { token: flags.token } : {},
    ...flags.permTimeoutMs !== void 0 ? { permTimeoutMs: flags.permTimeoutMs } : {},
    ...flags.llmBase || flags.llmModel || flags.llmKey || flags.llmFormat ? {
      llmSeed: {
        ...flags.llmBase ? { baseUrl: flags.llmBase } : {},
        ...flags.llmModel ? { model: flags.llmModel } : {},
        ...flags.llmKey ? { apiKey: flags.llmKey } : {},
        ...flags.llmFormat ? { format: flags.llmFormat } : {}
      }
    } : {}
  };
  let host;
  try {
    host = createMobileHost(options);
  } catch (err) {
    console.error("[mobile-host] \u542F\u52A8\u5931\u8D25\uFF1A" + (err instanceof Error ? err.message : String(err)));
    process.exitCode = 2;
    return;
  }
  try {
    const address = await host.listen();
    console.log(formatMobileHostBanner(host, address));
  } catch (err) {
    console.error("[mobile-host] \u76D1\u542C\u5931\u8D25\uFF1A" + (err instanceof Error ? err.message : String(err)));
    await host.close().catch(() => void 0);
    process.exitCode = 1;
    return;
  }
  let closing = false;
  const shutdown = (signal) => {
    if (closing) return;
    closing = true;
    console.log("[mobile-host] \u6536\u5230 " + signal + "\uFF0C\u6B63\u5728\u5173\u95ED\u2026");
    void host.close().then(() => {
      process.exitCode = 0;
    }).catch(() => {
      process.exitCode = 1;
    });
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}
var isEntry = (() => {
  const entry = process.argv[1] ?? "";
  return entry.endsWith("cli.ts") || entry.endsWith("cli.js");
})();
if (isEntry) void main();
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  parseCliArgs
});
