package model

import "time"

type Server struct {
	ID                 string     `db:"id"`
	Hostname           string     `db:"hostname"`
	Region             string     `db:"region"`
	City               string     `db:"city"`
	Country            string     `db:"country"`
	PublicIP           string     `db:"public_ip"`
	WGPort             int32      `db:"wg_port"`
	PublicKey          string     `db:"public_key"`
	Status             string     `db:"status"`
	Capacity           int32      `db:"capacity"`
	LoadFactor         float64    `db:"load_factor"`
	WGSubnet           string     `db:"wg_subnet"`
	DNSServer          string     `db:"dns_server"`
	AgentTokenHash     string     `db:"agent_token_hash" json:"-"`
	AgentTokenIssuedAt *time.Time `db:"agent_token_issued_at" json:"-"`
	CreatedAt          time.Time  `db:"created_at"`
	UpdatedAt          time.Time  `db:"updated_at"`
}

type Peer struct {
	ID                   string   `db:"id"`
	AccountID            string   `db:"account_id"`
	ServerID             string   `db:"server_id"`
	DeviceID             string   `db:"device_id"`
	DeviceName           string   `db:"device_name"`
	DevicePlatform       string   `db:"device_platform"`
	DeviceModel          string   `db:"device_model"`
	DeviceOSVersion      string   `db:"device_os_version"`
	ClientVersion        string   `db:"client_version"`
	Pubkey               string   `db:"pubkey"`
	PresharedKey         *string  `db:"preshared_key"`
	AllowedIPs           []string `db:"allowed_ips"`
	AssignedIP           string   `db:"assigned_ip"`
	Status               string   `db:"status"`
	ShieldPreset         string   `db:"shield_preset"`
	ShieldPolicySet      bool     `db:"shield_policy_set"`
	ShieldBlockMalicious bool     `db:"shield_block_malicious"`
	ShieldBlockAds       bool     `db:"shield_block_ads"`
	ShieldBlockAdult     bool     `db:"shield_block_adult"`
	ShieldBlockTrackers  bool     `db:"shield_block_trackers"`
	// IsPersistent marks a router or other manually imported WireGuard config.
	// Stale-peer cleanup never expires it. It is set only by the server from
	// the explicit create flag, never from device_platform or other metadata.
	IsPersistent    bool       `db:"is_persistent"`
	CreatedAt       time.Time  `db:"created_at"`
	LastHandshakeAt *time.Time `db:"last_handshake_at"`
	ExpiresAt       *time.Time `db:"expires_at"`
}

type ServerMetric struct {
	ID        int64     `db:"id"`
	ServerID  string    `db:"server_id"`
	Timestamp time.Time `db:"timestamp"`
	RXBytes   int64     `db:"rx_bytes"`
	TXBytes   int64     `db:"tx_bytes"`
	PeerCount int32     `db:"peer_count"`
}
