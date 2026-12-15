# Changelog

## 0.2.3 — 2026-12-15

The first release since 0.2.1: 0.2.2 was tagged with the package still at 0.2.1 and never reached npm.

- A DyNet2 0x10 with 03 at byte 9 (a button held to dim, let go) is a fade stopped: the area's channels are read back. It was read as the channel going to 0 %, which switched the light off in Matter.
- DyNet2 0x11, a channel faded to a preset (as a wall panel does), is read: the channel lights are read back once the fade is done, not at the next poll (an hour when live).
- A command the gateway does not take is no longer shown as done: Matter keeps the state it had, the controller is told it failed, and the light is read back.
- Commands go to the gateway ahead of reads waiting; a reading of all areas is not started twice over, and stops after three areas in a row do not answer, so a gateway that hangs does not pile up reads in front of commands.
- The DyNet port is connected again after 30 s of silence once it has sent heartbeats, rather than after the many minutes TCP keepalive takes to notice a dead connection.
- The settings page no longer gets the gateway password: a saved one shows as dots and is kept when left as it is. The README asks for a password on Matterbridge's frontend if others can reach it.
- Publishing: checked, built and packed in a job that cannot publish; only the tarball reaches the job with npm's publishing token, which installs nothing but a pinned npm and runs by hand on main only. CI installs with `npm ci`; actions are pinned to commits and kept current by Dependabot.
- DyNet 1 0x71, 0x72 and 0x73 (a channel faded to a level) have their fade in steps of 0.1 s, 1 s and 1 min, as Dynalite documents them. They were read as 0.02 s, 0.1 s and 1 s.
- Tests: the DyNet test vectors shared with the Python decoder (dynet-py v0.1.3) are read too.

## 0.2.1 — 2026-11-08

- Heard on the bus: an area the bus told only presets of is asked of the gateway once whether it has a temperature, so heating areas are offered as thermostats rather than lights. Until it has answered, both are offered.
- Matterbridge's own dialog: the password is masked (its form did not take the field's widget inside a list), and the Gateways section points to the plugin's own settings page.

## 0.2.0 — 2026-11-08

- A settings page of the plugin's own, opened with the globe button by the plugin in Matterbridge's list (in a large dialog, full screen on a phone, or a tab of its own):
  - gateways, areas and channels laid out compactly, each area on one row, with only the fields its type uses;
  - "Test connection" tries the gateway's web pages and its DyNet port before saving, and says when a port connects but has no routes;
  - "Heard on the bus" lists every area the bus has told of since start, with its channels, presets or temperature, to add with a click.
- Setpoints read "setpoint changed to" when changed at the thermostat, and "setpoint" when only told.

## 0.1.2 — 2026-10-15

- Described as "Matterbridge Signify Dynalite plugin", like the other plugins in Matterbridge's list (it is also the log prefix).

## 0.1.1 — 2026-10-15

- The first release published from GitHub, through npm's trusted publishing; the code is as in 0.1.0.

## 0.1.0 — 2026-10-14

First version.

- Lights: each channel as a dimmable or on/off light, or an area as one light switched by its presets.
- Heating: thermostat areas as Matter heating thermostats, with temperature and setpoint.
- Live updates from the gateway's DyNet TCP port (DyNet 1 and DyNet2), with a read-back after fades.
- Commands and reads over the gateway's HTTP API, one request at a time.
- Several gateways; devices identified by gateway name, area and channel.
- Two devices with the same name (a room's light and its thermostat) are told apart, as Matterbridge refuses the second.
