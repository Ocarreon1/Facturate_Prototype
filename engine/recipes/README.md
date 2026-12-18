# engine/recipes

Las recetas son **datos versionados**, no código por sitio.

En la arquitectura v2 no se escriben recetas por comercio en esta carpeta: el motor
(`demo/core`, `engine/`) aprende un portal nuevo con el explorador y guarda la receta
como JSON en el almacén (D1 en producción, `.recipes.json` en la demo).

Esta carpeta queda vacía a propósito: no debe contener selectores, URLs ni lógica de
ningún comercio específico.
