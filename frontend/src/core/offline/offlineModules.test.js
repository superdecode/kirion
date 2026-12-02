import { describe, it, expect } from 'vitest';
import { moduleForPath } from './offlineModules.js';

describe('moduleForPath', () => {
  it.each([
    ['/dropscan/escaneo', 'dropscan'],
    ['/surtido/validacion', 'surtido'],
    ['/despacho/validar', 'despacho'],
    ['/despacho/folios', 'despacho'],
    ['/inventario/escaneo', 'inventario'],
    ['/recepcion/escanear', 'recepcion'],
    ['/recepcion/escanear/', 'recepcion'],
    ['/recepcion/recibir', 'recepcion'],
    // The sidebar links use these capitalised URLs and the router matches them anyway.
    ['/DropScan/escaneo', 'dropscan'],
    ['/Inventario/escaneo', 'inventario'],
    ['/Surtido/validacion', 'surtido'],
    ['/Despacho/Validar', 'despacho'],
    ['/Recepcion/Escanear', 'recepcion'],
  ])('%s supports offline as %s', (path, key) => {
    expect(moduleForPath(path)).toBe(key);
  });

  it.each(['/', '/dropscan/tarimas', '/despacho/folios/12', '/DropScan/tarimas', '/Inventario/registros', '/Surtido/registros', '/devoluciones/entradas', '/anormalidades/registro', '/admin'])(
    '%s requires a connection', (path) => {
      expect(moduleForPath(path)).toBeNull();
    });
});
