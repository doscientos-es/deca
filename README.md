# @doscientos-es/deca

SDK TypeScript para emitir, rectificar, consultar y descargar documentos electrónicos de control administrativo del transporte (DeCA). Funciona en Node.js 18 o superior, en ESM y CommonJS. No necesita servidor intermedio ni lee variables de entorno.

```sh
npm install @doscientos-es/deca
```

Paquete restringido en npm: tu usuario o integración de instalación necesita permiso de lectura en el ámbito `@doscientos-es`.

## Modelo y adaptadores

`DeCAClient` valida un modelo único con Zod y delega en `DeCAAdapter`. Crea una instancia por empresa con sus propias credenciales. Selecciona el proveedor por **cuenta habilitada y domicilio fiscal o social**, no por dónde carga o descarga el vehículo.

| Adaptador                | Uso                                                                                       | Contrato                                                                                                                                                  |
| ------------------------ | ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PadelTAdapter`          | Empresas con una cuenta PADEL-T habilitada en Cataluña; permite operar en todo el Estado. | Usa el endpoint y los mapeos del contrato facilitados por la Generalitat. No incluye credenciales, URLs oficiales ni un mapeo homologado.                 |
| `GenericRestDeCAAdapter` | Empresas con un proveedor REST, dentro o fuera de Cataluña.                               | Convención canónica del SDK, no un estándar oficial ni una garantía de compatibilidad con DecaDoc, SERTEC u otros. Si difieren, implementa `DeCAAdapter`. |
| `MockDeCAAdapter`        | Desarrollo y pruebas sin credenciales.                                                    | Memoria por instancia, PDF de prueba y QR SVG en base64 para una URL `.invalid` que no ofrece verificación pública.                                       |

### Node.js: emitir y rectificar

```ts
import { createDeCAClientForTenant, type CreateDeCAInput } from '@doscientos-es/deca'

const client = createDeCAClientForTenant({ provider: 'mock' })
const input: CreateDeCAInput = {
  reference: 'ENV-010',
  idempotencyKey: 'emit-ENV-010-v1',
  shipper: { taxId: 'B12345674', name: 'Cargador demo', address: 'Calle de Prueba 1, Barcelona' },
  carrier: { taxId: '12345678Z', name: 'Transportista demo' },
  origin: {
    address: 'Calle 1',
    municipality: 'Barcelona',
    postalCode: '08001',
    province: 'Barcelona',
  },
  destination: {
    address: 'Calle 2',
    municipality: 'Cáceres',
    postalCode: '10001',
    province: 'Cáceres',
  },
  goods: { description: 'Cartón', weightKg: 350, packages: 12 },
  transportDate: '2026-12-15',
  vehicle: { plateNumber: '1234 BCD' },
}
const issued = await client.createDocument(input)
const corrected = await client.rectifyDocument(issued.documentId, {
  ...input,
  idempotencyKey: 'rect-ENV-010-v2',
  reason: 'Pesaje final',
  goods: { ...input.goods, weightKg: 360 },
})
const pdf = await client.downloadPdf(corrected.documentId, 'es')
const history = await client.listDocuments({ reference: input.reference, page: 1, pageSize: 25 })
```

La rectificación envía un documento completo y un motivo. La nueva versión tiene su propio `documentId`, URL y QR, y `rectifiesDocumentId` enlaza la anterior. En el mock, la anterior queda `RECTIFIED` y sigue accesible; solo puede rectificarse la versión vigente. Guarda la misma `idempotencyKey` por **operación** y reutilízala solo al reintentar exactamente los mismos datos. `reference` identifica el envío en el ERP/TMS; no sustituye la clave. En producción, el proveedor debe aplicar idempotencia persistente dentro de cada cuenta.

Los lugares usan `country: 'ES'` por defecto. Los idiomas canónicos son `ca`, `es`, `gl`, `eu` y `en` (`es` por defecto al emitir); la disponibilidad real depende del proveedor. El filtro usa páginas desde `1` y fechas inclusivas. Las respuestas HTTP canónicas se validan antes de devolverse.

### PADEL-T: conectar el contrato del entorno

```ts
import { createDeCAClientForTenant, type PadelTContract } from '@doscientos-es/deca'

export function connectPadel(baseUrl: string, token: string, contract: PadelTContract) {
  return createDeCAClientForTenant({
    provider: 'padel-t',
    domicile: 'catalonia',
    config: { environment: 'pre', baseUrl, auth: { type: 'bearer', token }, contract },
  })
}
```

Define `createPath`, `rectifyPath`, `getPath`, `listPath` y `pdfPath` como rutas relativas a la URL del API. Las funciones de ruta reciben IDs ya codificados y `listPath` recibe los filtros. `mapCreate` y `mapRectification` convierten los datos canónicos en el payload oficial; `mapDocument` y `mapList` convierten la respuesta oficial al esquema canónico. Usa funciones puras. El transporte emplea `POST` para las escrituras y `GET` para consultas y PDF; contrástalo con el contrato del piloto antes de habilitarlo. Si el flujo oficial necesita otros verbos o pasos, impleméntalos en un `DeCAAdapter` específico.

`baseUrl` se puede sustituir por `environments: { pre, pro }`. Además de Bearer, se admite `apiKey` (cabecera por defecto `X-API-Key`) y OAuth2 `client_credentials` (`tokenUrl`, `clientId`, `clientSecret`, `scope` opcional). El token se almacena solo por instancia, se renueva antes de caducar y se renueva una vez ante un 401, conservando la clave idempotente. Consulta la documentación del proveedor para confirmar también autenticación, mTLS, locales, versionado, retención y semántica idempotente.

### REST: contrato HTTP canónico

| Operación  | Ruta                                           |
| ---------- | ---------------------------------------------- |
| Emitir     | `POST /documents`                              |
| Rectificar | `POST /documents/:id/rectify`                  |
| Consultar  | `GET /documents/:id`                           |
| Listar     | `GET /documents?reference=…&page=…&pageSize=…` |
| PDF        | `GET /documents/:id/pdf?locale=es`             |

Las escrituras llevan `Idempotency-Key` y JSON canónico sin `idempotencyKey`. Las consultas devuelven un `DeCADocument`, un `PaginatedDeCAList` o bytes PDF. Hay timeout por petición (15 segundos por defecto, incluida la lectura del cuerpo), sin redirecciones ni reintentos generales de escritura. Para mTLS, pasa `customFetch` desde el servidor con el `Agent` de `undici` que configure tu aplicación para el `.p12`/`.pfx`. El SDK no añade `undici` como dependencia ni lee certificados.

El transporte limita las respuestas JSON a 8 MiB, los PDF a 32 MiB y los errores a 64 KiB. Las páginas se limitan a 100 documentos antes de validar los elementos. Esta comprobación limita la exposición del SDK al problema de colecciones de [Zod 3](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5); no elimina el aviso de `npm audit` para esa rama.

### NestJS: servicio por empresa autenticada

```ts
import { Inject, Injectable } from '@nestjs/common'
import { createDeCAClientForTenant, type DeCATenantConfig } from '@doscientos-es/deca'

@Injectable()
export class DeCaService {
  constructor(
    @Inject('DECA_CONFIGS') private readonly configs: ReadonlyMap<string, DeCATenantConfig>,
  ) {}

  async get(authorizedTenantId: string, documentId: string) {
    const config = this.configs.get(authorizedTenantId)
    if (!config) throw new Error('Empresa sin proveedor DeCA')
    return createDeCAClientForTenant(config).getDocument(documentId)
  }
}
```

Registra `DECA_CONFIGS` con configuración del servidor. Si cacheas clientes, hazlo por ID de empresa y versión de las credenciales; invalídalos al rotar. El ejemplo crea una instancia por consulta: reutilízala por tenant si quieres conservar la caché OAuth o el mock.

### Next.js: descarga privada en un Route Handler

```ts
import { createDeCAClientForTenant } from '@doscientos-es/deca'
import { requireDocumentAccess, readDeCAConfig } from '@/server/deca-access'

export const runtime = 'nodejs'

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params
  const tenantId = await requireDocumentAccess(request, id)
  const client = createDeCAClientForTenant(await readDeCAConfig(tenantId))
  const body = await client.downloadPdf(id)
  return new Response(body, {
    headers: { 'Content-Type': 'application/pdf', 'Cache-Control': 'private, no-store' },
  })
}
```

`requireDocumentAccess` y `readDeCAConfig` son funciones de la aplicación: valida sesión y acceso al documento antes de cargar las credenciales de la empresa. No expongas configuraciones, cuerpos de error ni instancias autenticadas al navegador. `DeCAValidationError` incluye rutas de campo; `DeCAAuthError`, `DeCATimeoutError` y `DeCAApiError` distinguen fallos del proveedor. Si necesitas `details` para soporte, aplica redacción explícita: puede contener datos personales.

## Alcance normativo

Referencias: [Orden FOM/2861/2012](https://www.boe.es/buscar/act.php?id=BOE-A-2013-154), [Ley 9/2025, disposición transitoria octava](https://www.boe.es/buscar/act.php?id=BOE-A-2025-24545), [Resolución de 5 de junio de 2026](https://www.boe.es/buscar/act.php?id=BOE-A-2026-12784) y [anuncio oficial de PADEL-T](https://govern.cat/salapremsa/notes-premsa/880660/territori-impulsa-padel-t-una-nova-eina-gratuita-per-gestionar-digitalment-la-documentacio-del-transport-de-mercaderies).

El modelo incluye domicilio del cargador, observaciones y autorización especial de circulación, que debe consignarse cuando proceda. Para conjuntos articulados debe consignarse también la matrícula del remolque. El SDK no es un archivo legal ni certifica el cumplimiento: los obligados han de conservar un ejemplar legible e íntegro al menos un año. Confirma que el proveedor y el proceso de la empresa cubran conservación, acceso en inspección y cualquier requisito adicional aplicable.

## Desarrollo y publicación

Usa Node.js 24 para desarrollo. `npm ci` instala el lockfile y `npm run release:check` verifica Oxlint, TypeScript, Vitest, build y contenido del paquete. CI comprueba además que los puntos de entrada funcionan en Node.js 18.

La publicación empieza desactivada. Un mantenedor debe crear el paquete restringido en la organización npm y asociar el [Trusted Publisher](https://docs.npmjs.com/trusted-publishers/) a `doscientos-es/deca`, workflow `ci-publish.yml`, entorno `npm-production`, con permiso para publicar. Si aún no existe el paquete, realiza primero la publicación inicial restringida con una cuenta autorizada y etiqueta ese commit con la versión inicial mientras la automatización sigue desactivada. Configura el entorno de GitHub para permitir `main` y etiquetas `v*`, y activa la variable de repositorio `NPM_RELEASE=enabled` solo al terminar. No guardes un token npm en GitHub; npm no genera attestations de provenance desde repositorios privados.

Cada push a `main` aplica la política de `doscientos-es/actions/npm-auto-release`: sube un parche si no cambiaste la versión o conserva un incremento deliberado. Para minor/major usa `npm version minor --no-git-tag-version` o `npm version major --no-git-tag-version` y versiona manifiesto y lockfile. El bot debe poder enviar el commit de versión y su etiqueta en una operación atómica. Una etiqueta manual `vX.Y.Z` debe apuntar a un commit de `main` cuyo manifiesto indique esa versión. Si npm falla después de crear la etiqueta, reejecuta el job de publicación o lanza el workflow desde esa etiqueta; no cambies la etiqueta ni vuelvas a publicar una versión ya registrada. Las notas de release se generan desde Conventional Commits con `@doscientos/changelog`.

El código sigue siendo privado. Para abrirlo, acuerda primero una licencia y actualiza `LICENSE`, el campo `license` y `publishConfig.access`; revisa también la visibilidad del repositorio y los permisos del entorno.
