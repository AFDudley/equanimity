"""Flask-ZODB, vendored and ported to Python 3 / Flask 3.

Original: Flask-ZODB 0.1 by Dag Odenhall (BSD). Ported for equanimity's py3
branch: the old ``flaskext.zodb`` namespace package was Python 2 only and used
Flask internals removed in Flask 2.3+. Changes from the original:

- ``UserDict.IterableUserDict`` -> ``collections.UserDict`` (py3 UserDict is
  already iterable).
- ``werkzeug.cached_property`` -> ``functools.cached_property`` (werkzeug
  dropped its copy).
- ``basestring`` -> ``str``.
- ``flask._request_ctx_stack.top`` (removed in Flask 2.3) -> ``flask.g``, the
  supported request-scoped store, for the per-request ZODB connection.
"""

import flask
import transaction
import zodburi

from collections import UserDict
from functools import cached_property

from ZODB.DB import DB

from BTrees.OOBTree import OOBTree as BTree
from persistent import Persistent as Object
from persistent.list import PersistentList as List
from persistent.mapping import PersistentMapping as Dict


__all__ = ['ZODB', 'ZODBConnector', 'Object', 'List', 'Dict', 'BTree']


class ZODB(UserDict):
    """Extension object.  Behaves as the root object of the storage during
    requests, i.e. a :class:`~persistent.mapping.PersistentMapping`.

    ::

        db = ZODB()

        app = Flask(__name__)
        db.init_app(app)

    As a shortcut if you initiate ZODB after Flask you can do this::

        app = Flask(__name__)
        db = ZODB(app)

    """

    def __init__(self, app=None):
        if app is not None:
            self.init_app(app)

    def init_app(self, app):
        """Configure a Flask application to use this ZODB extension."""
        if not hasattr(app, 'extensions'):
            app.extensions = {}
        assert 'zodb' not in app.extensions, \
               'app already initiated for zodb'
        app.extensions['zodb'] = ZODBConnector(self, app)
        app.teardown_request(self.close_db)

    def close_db(self, exception):
        """Added as a :meth:`~flask.Flask.teardown_request` to applications
        to commit the transaction and disconnect ZODB if it was used during
        the request."""
        if self.is_connected:
            if exception is None and not transaction.isDoomed():
                transaction.commit()
            else:
                transaction.abort()
            self.connection.close()
            # Remove the closed connection from flask.g so a later access in the
            # same app context opens a fresh one. The original stored this on the
            # request-context top, which vanished when the context popped; flask.g
            # persists, so a stale closed connection must be dropped explicitly.
            flask.g.pop('zodb_connection', None)

    def create_db(self, app):
        """Create a ZODB connection pool from the `app` configuration."""
        assert 'ZODB_STORAGE' in app.config, \
               'ZODB_STORAGE not configured'
        storage = app.config['ZODB_STORAGE']
        if isinstance(storage, str):
            factory, dbargs = zodburi.resolve_uri(storage)
        elif isinstance(storage, tuple):
            factory, dbargs = storage
        else:
            factory, dbargs = storage, {}
        return DB(factory(), **dbargs)

    @property
    def is_connected(self):
        """True if there is a Flask request and ZODB was connected."""
        return (flask.has_request_context() and
                'zodb_connection' in flask.g)

    @property
    def connection(self):
        """Request-bound database connection."""
        assert flask.has_request_context(), \
               'tried to connect zodb outside request'
        if not self.is_connected:
            connector = flask.current_app.extensions['zodb']
            flask.g.zodb_connection = connector.db.open()
            transaction.begin()
        return flask.g.zodb_connection

    @property
    def data(self):
        return self.connection.root()


class ZODBConnector(object):
    """Adds a ZODB connection pool to a Flask application."""

    def __init__(self, ext, app):
        self.ext = ext
        self.app = app

    @cached_property
    def db(self):
        """Connection pool."""
        return self.ext.create_db(self.app)
