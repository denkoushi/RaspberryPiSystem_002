import { BlockList, isIP } from 'node:net';

const loopbackAddresses = new BlockList();
loopbackAddresses.addSubnet('127.0.0.0', 8, 'ipv4');
loopbackAddresses.addAddress('::1', 'ipv6');

const privateNetworkAddresses = new BlockList();
privateNetworkAddresses.addSubnet('127.0.0.0', 8, 'ipv4');
privateNetworkAddresses.addSubnet('10.0.0.0', 8, 'ipv4');
privateNetworkAddresses.addSubnet('172.16.0.0', 12, 'ipv4');
privateNetworkAddresses.addSubnet('192.168.0.0', 16, 'ipv4');
privateNetworkAddresses.addAddress('::1', 'ipv6');
privateNetworkAddresses.addSubnet('fc00::', 7, 'ipv6');

export function isLoopbackAddress(address: string | undefined): boolean {
  if (!address) return false;
  const family = isIP(address);
  if (family === 0) return false;
  return loopbackAddresses.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

export function isPrivateNetworkAddress(address: string | undefined): boolean {
  if (!address) return false;
  const ip = address.startsWith('::ffff:') ? address.slice('::ffff:'.length) : address;
  const family = isIP(ip);
  if (family === 0) return false;
  return privateNetworkAddresses.check(ip, family === 4 ? 'ipv4' : 'ipv6');
}
