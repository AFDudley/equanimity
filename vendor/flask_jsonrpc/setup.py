#!/usr/bin/env python
# -*- coding: utf-8 -*-
import os
from setuptools import setup, find_packages

_HERE = os.path.dirname(os.path.abspath(__file__))
_BROWSE_ROOT = os.path.join(_HERE, 'flask_jsonrpc', 'views', 'browse')

_browse_data = [
    os.path.relpath(os.path.join(dirpath, filename), os.path.join(_HERE, 'flask_jsonrpc'))
    for dirpath, _dirnames, filenames in os.walk(_BROWSE_ROOT)
    for filename in filenames
]

setup(
    name='Flask-JSONRPC',
    version='0.2+equanimity.vendored',
    url='https://github.com/cenobites/flask-jsonrpc',
    license='New BSD License',
    author='Nycholas de Oliveira e Oliveira',
    author_email='nycholas@gmail.com',
    description='Adds JSONRPC support to Flask.',
    packages=find_packages(),
    package_data={'flask_jsonrpc': _browse_data},
    zip_safe=False,
    platforms='any',
    install_requires=[
        'Flask',
    ],
)
