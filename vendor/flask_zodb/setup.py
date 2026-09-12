from setuptools import setup

# Vendored, Python-3/Flask-3 port of Flask-ZODB 0.1 (Dag Odenhall, BSD).
# Single-module distribution: installs the top-level `flask_zodb` module.
setup(
    name='Flask-ZODB',
    version='0.1+equanimity.vendored',
    description='ZODB integration for Flask (vendored py3 port)',
    py_modules=['flask_zodb'],
    install_requires=['Flask', 'ZODB', 'zodburi', 'transaction', 'BTrees', 'persistent'],
)
