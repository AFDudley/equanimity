

# Equanimity

Equanimity es un juego de construcción de mundos con un fuerte énfasis en el combate por turnos basado en escuadrones y en el equilibrio.

## Instalación

Primero, crea un entorno virtual, clona el repositorio dentro del entorno y navega al directorio del repositorio.

Luego, instala las dependencias:

> $ pip install -r requirements.txt

Luego, crea los directorios:

> $ mkdir logs

> $ mkdir -p DBs/World

Inicia la instancia de ZODB:

> $ runzeo -C zeo/zeoWorld.conf &

A continuación, crea el mundo:

> $ tools/init._db.py

Ejecuta el servidor WSGI:

> $ ./run_wsgi_server.sh

Finalmente, ejecuta la demostración:

> $ tools/demo.py --url=http://127.0.0.1:8080

##Ejecutar pruebas
Desde dentro del entorno virtual
> $ ./setup.py test [--nose-only] [--run-failed]

Los informes de cobertura se imprimirán en la terminal al ejecutar las pruebas.
--nose-only indica ejecutar solo el ejecutor de pruebas nose, y no los verificadores pep8 y pyflakes
--run-failed pasa esta opción a nose, lo que hará que se ejecuten únicamente las pruebas fallidas
