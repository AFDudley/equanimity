"""Vendored, Python 3.12-ported build of FormEncode.

Ported from the xsleonard/formencode fork pinned at
24bfafbb5e03afdbfd5f99afdae381e57e9d2984 (2013), originally licensed
under the Python Software Foundation License. See LICENSE.
"""

from setuptools import setup, find_packages

setup(
    name="FormEncode",
    version="1.3.0dev+equanimity.vendored",
    description="HTML form validation, generation, and conversion package",
    long_description=__doc__,
    author="Ian Bicking",
    author_email="ianb@colorstudy.com",
    url="http://formencode.org",
    license="PSF",
    zip_safe=False,
    packages=find_packages(),
    package_data={"formencode": ["i18n/*.pot", "i18n/*/LC_MESSAGES/*.po", "i18n/*/LC_MESSAGES/*.mo"]},
    include_package_data=True,
)
