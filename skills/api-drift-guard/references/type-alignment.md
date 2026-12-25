# Type alignment and severity reference

This file explains deterministic comparison rules. The scanner never guesses equivalences beyond the mappings listed here.

## 1. OpenAPI / JSON Schema / TypeScript / Pydantic mapping

| Domain concept | OpenAPI 3.x / JSON Schema | Swagger 2.0 | TypeScript | Pydantic (Python) | Scanner treatment |
|---|---|---|---|---|---|
| String | `type: string` | `type: string` | `string` | `str` | Exact match |
| Integer | `type: integer` | `type: integer` | `number` (TS has no integer primitive) | `int` | `integer` and `number` treated compatible in OpenAPI-vs-TS model mode; flagged in OpenAPI version diff |
| Float / double | `type: number`, `format: float/double` | `type: number` | `number` | `float` | `number`; format changes in OpenAPI diff produce Warning |
| Decimal | `type: string` or `number` (framework dependent) | `type: string`/`number` | `string` or `number` | `Decimal` | Must be checked against generated OpenAPI; `Decimal` often serializes as string |
| Boolean | `type: boolean` | `type: boolean` | `boolean` | `bool` | Exact match |
| Date / datetime | `type: string`, `format: date/date-time` | same | `string` (or `Date` in non-wire client models) | `date` / `datetime` | Wire format is string; TS `Date` in an interface is unresolved (`UNVERIFIED_TYPE`) unless mapped to string |
| UUID | `type: string`, `format: uuid` | same | `string` (branded `string & ...` is unsupported) | `UUID` | Compares as string; brand intersections are unverified |
| Array | `type: array`, `items` | same | `T[]`, `Array<T>`, `ReadonlyArray<T>` | `list[T]` / `List[T]` | Recursively compares `items` |
| Dictionary / map | `type: object`, `additionalProperties` | same | `Record<K, V>` or string index signature | `dict[K, V]` | Emits `UNVERIFIED_CONSTRUCT` note for `Record` note/index caveats and compares known fields; dynamic keys need human review |
| Nullable value | `nullable: true` (OAS 3.0), `type: [T, "null"]` (3.1), `$ref` in `oneOf` with `null` | `x-nullable: true` | `T \| null` | `Optional[T]` / `T \| None` | `null` union supported; `nullable` changes graded by request/response polarity |
| Literal / enum | `enum: [...]` | `enum: [...]` | `'a' \| 'b'`, numeric/string literal types, TS `enum` | `Literal[...]`, `Enum` subclass | String/number/boolean literal unions and TS enums supported; non-string mixed unions unverified |
| Required property | member of `required: [...]` | member of `required: [...]` | property without `?` and without `\| undefined` | field without default (see Python Optional caveat below) | Compared explicitly; `?` and `\| undefined` both mean optional in TS parser |

### Critical Python `Optional` vs TypeScript `?` trap

In Python/Pydantic, `Optional[str]` (or `str | None`) primarily permits `None`/null. Without an explicit default such as `= None`, Pydantic v2 may still mark the property as **required in OpenAPI**, whereas `Optional[str] = None` makes it not required. By contrast, TypeScript `name?: string` means the key may be omitted. Therefore:

- `required: [name]` + `type: string, nullable: true` corresponds to TS `{ name: string | null }` (key present, value nullable), not `{ name?: string }`.
- The standalone OpenAPI-vs-TS mode classifies `required` vs `?` differences as `REQUIREDNESS_MISMATCH` (Warning) because model direction (request vs response) is not known for a named schema.

## 2. Polarity: why direction changes severity

A server request contract and response contract have opposite compatibility polarity:

- **Request side**: tightening what the server accepts breaks callers. Relaxing validation is non-breaking.
- **Response side**: weakening guarantees breaks consumers. Removing a field or making it optional/nullable can crash client code.

## 3. OpenAPI version diff severity rules (`--baseline` + `--current`)

| Change | Request polarity | Response polarity |
|---|---|---|
| Endpoint removed | Breaking | Breaking |
| Endpoint added | Info | Info |
| Required parameter or field added | Breaking (`REQUEST_REQUIRED_FIELD_ADDED` / `REQUEST_REQUIRED_PARAMETER_ADDED`) | Info (`RESPONSE_REQUIRED_FIELD_ADDED` for body fields) |
| Optional parameter or field added | Info | Info |
| Field/property removed | Breaking (may be rejected by server; `REQUEST_FIELD_REMOVED`) | Breaking (`RESPONSE_FIELD_REMOVED`) |
| Optional -> required | Breaking (`REQUEST_FIELD_BECAME_REQUIRED`) | Info (`RESPONSE_FIELD_BECAME_REQUIRED`) |
| Required -> optional | Info (`REQUEST_FIELD_BECAME_OPTIONAL`) | Breaking (`RESPONSE_FIELD_BECAME_OPTIONAL`) |
| Type changed | Breaking (except `integer` -> `number` request widening = Info) | Breaking (except `number` -> `integer` response narrowing = Info) |
| `nullable` false -> true | Info (accepts null too) | Breaking (clients must handle null) |
| `nullable` true -> false | Breaking (null no longer accepted) | Info (response no longer null) |
| Enum value removed | Breaking | Info |
| Enum value added | Info | Warning (exhaustive client switches/unions risk) |
| Format changed | Warning | Warning |
| Response status removed | N/A | Breaking |
| Response status added | N/A | Info |

## 4. Standalone OpenAPI schema vs TypeScript model (`--openapi` + `--ts`)

OpenAPI `components.schemas` (or Swagger `definitions`) are compared to local TS `interface`, `type`, or `enum` declarations matched by name, or by `--map` (`{ "<OpenApiName>": "<TsName>" }`).

| Difference | Code | Severity |
|---|---|---|
| OpenAPI schema has no TS counterpart (auto-name match) | `TS_TYPE_NOT_FOUND` | Warning (may be unused schema) |
| Explicitly mapped TS counterpart missing | `TS_TYPE_NOT_FOUND` | Breaking |
| Required OpenAPI property absent in TS | `OPENAPI_FIELD_MISSING_IN_TS` | Breaking |
| Optional OpenAPI property absent in TS | `OPENAPI_FIELD_MISSING_IN_TS` | Warning |
| Extra TS property not in OpenAPI | `EXTRA_FIELD_IN_TS` | Warning |
| `?` / `undefined` optionality differs | `REQUIREDNESS_MISMATCH` | Warning (polarity unknown for standalone model) |
| Type kind differs (`integer` vs `number` excepted) | `TYPE_CHANGED` | Breaking |
| Enum values differ | `ENUM_VALUES_MISMATCH` | Warning |
| Nullable differs | `NULLABILITY_CHANGED` | Warning |
| Unsupported type on either side | `UNVERIFIED_TYPE` | Warning |
| Mapped type, method, heritage issue, generic limit, `Record` note | `UNVERIFIED_CONSTRUCT` | Warning (known fields still compared) |

## 5. Syntax intentionally outside deterministic MVP coverage

The following are never silently treated as equal. They either produce `UNVERIFIED_*` findings (Warning) or cause exit code 2 for malformed input:

- YAML anchors (`&`), aliases (`*`), merge keys (`<<`), custom tags, and multi-document YAML streams. Tab indentation is rejected. Flow arrays/objects must be single-line.
- External `$ref` (`https://...`, `./other.yaml#/...`) — only local `#/...` JSON pointers are resolved.
- OpenAPI `allOf` containing non-object members, general `oneOf`/`anyOf` unions (except nullable `T | null` forms).
- TypeScript generic type parameters and custom generic instantiations (e.g. `Foo<T>`, `Partial<User>`, `Pick<User, 'id'>`), `keyof`, `typeof`, mapped types, tuple types, template-literal interpolation, function/method signatures, and intersections with non-objects.
- TypeScript classes with decorators/initializers as DTO declarations (parse only `interface`, `type`, `enum` declarations). `Date`, imported external types, or ambient library types that are not declared locally are reported as `UNVERIFIED_TYPE`.
- Pydantic/Python source files are not parsed directly. Export OpenAPI from the running schema generator and scan that file.

Human reviewers must decide whether to exclude or separately verify any component/model carrying `UNVERIFIED_*` findings before declaring compatibility.
