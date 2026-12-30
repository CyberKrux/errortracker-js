/*!
 * errortracker React adapter v1.0.0. No JSX, no build step.
 *
 *   import { ErrorBoundary, reactErrorHandler } from 'errortracker-browser/react';
 *
 *   // React 16-18 (and 19): wrap the app, show a fallback when a render crashes.
 *   <ErrorBoundary fallback={<p>Something went wrong.</p>}><App /></ErrorBoundary>
 *
 *   // React 19: also catch errors React handles itself.
 *   createRoot(el, { onUncaughtError: reactErrorHandler(), onCaughtError: reactErrorHandler() })
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('react'), require('./errortracker.js'));
  else root.ErrorTrackerReact = factory(root.React, root.ErrorTracker);
}(typeof self !== 'undefined' ? self : this, function (React, ErrorTracker) {
  'use strict';

  function componentStackTag(info) {
    var s = info && info.componentStack ? String(info.componentStack) : '';
    // First few components, e.g. "CheckoutForm < Checkout < App": enough to find it, small to send.
    var names = (s.match(/(?:at |^\s*)([A-Z][\w$.]*)/gm) || []).map(function (x) { return x.replace(/^\s*(at )?/, ''); });
    return names.slice(0, 6).join(' < ');
  }

  function report(error, info) {
    var tags = { mechanism: 'react' };
    var where = componentStackTag(info);
    if (where) tags.component = where.slice(0, 200);
    return ErrorTracker.captureException(error, { tags: tags });
  }

  function ErrorBoundary(props) {
    React.Component.call(this, props);
    this.state = { error: null };
    this.reset = this.reset.bind(this);
  }
  ErrorBoundary.prototype = Object.create(React.Component.prototype);
  ErrorBoundary.prototype.constructor = ErrorBoundary;
  ErrorBoundary.getDerivedStateFromError = function (error) { return { error: error }; };
  ErrorBoundary.prototype.componentDidCatch = function (error, info) {
    var id = report(error, info);
    if (typeof this.props.onError === 'function') {
      try { this.props.onError(error, info, id); } catch (e) { /* ignore */ }
    }
  };
  ErrorBoundary.prototype.reset = function () { this.setState({ error: null }); };
  ErrorBoundary.prototype.render = function () {
    if (this.state.error) {
      var fb = this.props.fallback;
      if (typeof fb === 'function') return fb({ error: this.state.error, reset: this.reset });
      return fb === undefined ? null : fb;
    }
    return this.props.children;
  };

  /** For React 19 createRoot({ onUncaughtError, onCaughtError, onRecoverableError }). */
  function reactErrorHandler(next) {
    return function (error, info) {
      try { report(error, info); } catch (e) { /* ignore */ }
      if (typeof next === 'function') next(error, info);
    };
  }

  return { ErrorBoundary: ErrorBoundary, reactErrorHandler: reactErrorHandler };
}));
