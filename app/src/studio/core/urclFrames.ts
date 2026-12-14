/** The SPARK periodic status frames (STATUS_0 … STATUS_7) URCL records, for decoding URCL entries in a WPILOG
 * (urcl.ts). Extracted from the CAN specifications AdvantageScope ships (src/hub/dataSources/schema/spark/
 * spark-frames-2025.ts and spark-frames-2026.ts), which REV Robotics publishes under this licence:
 *
 * Copyright 2024 REV Robotics
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
 * documentation files (the “Software”), to deal in the Software without restriction, including without limitation
 * the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and
 * to permit persons to whom the Software is furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all copies or substantial portions
 * of the Software.
 *
 * THE SOFTWARE IS PROVIDED “AS IS”, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO
 * THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF
 * CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
 * DEALINGS IN THE SOFTWARE.
 *
 * Each signal: [name, type, bit position, length in bits, scale, offset, decoded min, decoded max, description]. */

export type SparkSignal = [name: string, type: "int" | "uint" | "float" | "double" | "boolean", bit: number, bits: number, scale: number, offset: number, min: number | null, max: number | null, description: string | null];
export interface SparkFrame {
  apiClass: number;
  apiIndex: number;
  lengthBytes: number;
  signals: SparkSignal[];
}

/** Firmware 25. */
export const SPARK_FRAMES_2025: SparkFrame[] = [
  { apiClass: 46, apiIndex: 0, lengthBytes: 8, signals: [
    ["Applied Output","int",0,16,0.00003082369457075716,0,-1,1,null],
    ["Voltage","uint",16,12,0.0073260073260073,0,null,null,null],
    ["Current","uint",28,12,0.0366300366300366,0,null,null,null],
    ["Motor Temperature","uint",40,8,1,0,null,null,null],
    ["Hard Forward Limit Reached","boolean",48,1,1,0,null,null,"Whether the forward physical limit switch has been reached."],
    ["Hard Reverse Limit Reached","boolean",49,1,1,0,null,null,"Whether the reverse physical limit switch has been reached."],
    ["Soft Forward Limit Reached","boolean",50,1,1,0,null,null,"Whether the forward software-defined position limit has been reached."],
    ["Soft Reverse Limit Reached","boolean",51,1,1,0,null,null,"Whether the reverse software-defined position limit has been reached."],
    ["Inverted","boolean",52,1,1,0,null,null,null],
    ["Primary Heartbeat Lock","boolean",53,1,1,0,null,null,"Indicates that the SPARK is in competition mode and will ignore the Secondary Heartbeat until it is power cycled."],
    ["Reserved","uint",54,10,1,0,null,null,null]
  ] },
  { apiClass: 46, apiIndex: 1, lengthBytes: 8, signals: [
    ["Other Fault","boolean",0,1,1,0,null,null,null],
    ["Motor Type Fault","boolean",1,1,1,0,null,null,null],
    ["Sensor Fault","boolean",2,1,1,0,null,null,null],
    ["CAN Fault","boolean",3,1,1,0,null,null,null],
    ["Temperature Fault","boolean",4,1,1,0,null,null,null],
    ["Gate Driver Fault","boolean",5,1,1,0,null,null,null],
    ["SPARK EEPROM Fault","boolean",6,1,1,0,null,null,null],
    ["Firmware Fault","boolean",7,1,1,0,null,null,null],
    ["Reserved Actives","uint",8,8,1,0,null,null,"Reserved space for future active (non-sticky) faults and warnings."],
    ["Brownout Warning","boolean",16,1,1,0,null,null,null],
    ["Overcurrent Warning","boolean",17,1,1,0,null,null,null],
    ["SPARK EEPROM Warning","boolean",18,1,1,0,null,null,null],
    ["Ext EEPROM Warning","boolean",19,1,1,0,null,null,null],
    ["Sensor Warning","boolean",20,1,1,0,null,null,null],
    ["Stall Warning","boolean",21,1,1,0,null,null,null],
    ["Has Reset Warning","boolean",22,1,1,0,null,null,null],
    ["Other Warning","boolean",23,1,1,0,null,null,null],
    ["Other Sticky Fault","boolean",24,1,1,0,null,null,null],
    ["Motor Type Sticky Fault","boolean",25,1,1,0,null,null,null],
    ["Sensor Sticky Fault","boolean",26,1,1,0,null,null,null],
    ["CAN Sticky Fault","boolean",27,1,1,0,null,null,null],
    ["Temperature Sticky Fault","boolean",28,1,1,0,null,null,null],
    ["Gate Driver Sticky Fault","boolean",29,1,1,0,null,null,null],
    ["SPARK EEPROM Sticky Fault","boolean",30,1,1,0,null,null,null],
    ["Firmware Sticky Fault","boolean",31,1,1,0,null,null,null],
    ["Reserved Stickies","uint",32,8,1,0,null,null,"Reserved space for future sticky faults and warnings."],
    ["Brownout Sticky Warning","boolean",40,1,1,0,null,null,null],
    ["Overcurrent Sticky Warning","boolean",41,1,1,0,null,null,null],
    ["SPARK EEPROM Sticky Warning","boolean",42,1,1,0,null,null,null],
    ["Ext EEPROM Sticky Warning","boolean",43,1,1,0,null,null,null],
    ["Sensor Sticky Warning","boolean",44,1,1,0,null,null,null],
    ["Stall Sticky Warning","boolean",45,1,1,0,null,null,null],
    ["Has Reset Sticky Warning","boolean",46,1,1,0,null,null,null],
    ["Other Sticky Warning","boolean",47,1,1,0,null,null,null],
    ["Is Follower","boolean",48,1,1,0,null,null,null],
    ["Reserved","uint",49,15,1,0,null,null,null]
  ] },
  { apiClass: 46, apiIndex: 2, lengthBytes: 8, signals: [
    ["Primary Encoder Velocity","float",0,32,1,0,null,null,"By default, the unit is RPM, but it can be changed implicitly using the Velocity Conversion Factor parameter."],
    ["Primary Encoder Position","float",32,32,1,0,null,null,"By default, the unit is rotations, but it can be changed implicitly using the Position Conversion Factor parameter."]
  ] },
  { apiClass: 46, apiIndex: 3, lengthBytes: 8, signals: [
    ["Analog Voltage","uint",0,10,0.0048973607038123,0,0,5,null],
    ["Analog Velocity","int",10,22,0.007812026887906498,0,null,null,"By default, the unit is RPM, but it can be changed implicitly using the Analog Velocity Conversion Factor parameter."],
    ["Analog Position","float",32,32,1,0,null,null,"By default, the unit is rotations, but it can be changed implicitly using the Analog Position Conversion Factor parameter."]
  ] },
  { apiClass: 46, apiIndex: 4, lengthBytes: 8, signals: [
    ["External or Alt Encoder Velocity","float",0,32,1,0,null,null,"By default, the unit is RPM, but it can be changed implicitly using the External/Alternate Encoder Velocity Conversion Factor parameter."],
    ["External or Alt Encoder Position","float",32,32,1,0,null,null,"By default, the unit is rotations, but it can be changed implicitly using the External/Alternate Encoder Position Conversion Factor parameter."]
  ] },
  { apiClass: 46, apiIndex: 5, lengthBytes: 8, signals: [
    ["Duty Cycle Encoder Velocity","float",0,32,1,0,null,null,"By default, the unit is RPM, but it can be changed implicitly using the Duty Cycle Velocity Conversion Factor parameter."],
    ["Duty Cycle Encoder Position","float",32,32,1,0,null,null,"By default, the unit is rotations, but it can be changed implicitly using the Duty Cycle Position Conversion Factor parameter."]
  ] },
  { apiClass: 46, apiIndex: 6, lengthBytes: 8, signals: [
    ["Unadjusted Duty Cycle","uint",0,16,0.00001541161211566339,0,0,1,"The duty cycle from 0 to 1, with no inversion or conversion factor applied."],
    ["Duty Cycle Period","uint",16,16,1,0,null,null,null],
    ["Duty Cycle No Signal","boolean",32,1,1,0,null,null,null],
    ["Duty Cycle Reserved","int",33,31,1,0,null,null,null]
  ] },
  { apiClass: 46, apiIndex: 7, lengthBytes: 8, signals: [
    ["I Accumulation","float",0,32,1,0,null,null,null],
    ["Reserved","int",32,32,1,0,null,null,null]
  ] }
];

/** Firmware 26 and later. */
export const SPARK_FRAMES_2026: SparkFrame[] = [
  { apiClass: 46, apiIndex: 0, lengthBytes: 8, signals: [
    ["Applied Output","int",0,16,0.00003082369457075716,0,-1,1,null],
    ["Voltage","uint",16,12,0.0073260073260073,0,null,null,null],
    ["Current","uint",28,12,0.0366300366300366,0,null,null,null],
    ["Motor Temperature","uint",40,8,1,0,null,null,null],
    ["Hard Forward Limit Reached","boolean",48,1,1,0,null,null,"Whether the forward physical limit switch has been reached"],
    ["Hard Reverse Limit Reached","boolean",49,1,1,0,null,null,"Whether the reverse physical limit switch has been reached"],
    ["Soft Forward Limit Reached","boolean",50,1,1,0,null,null,"Whether the forward software-defined position limit has been reached"],
    ["Soft Reverse Limit Reached","boolean",51,1,1,0,null,null,"Whether the reverse software-defined position limit has been reached"],
    ["Inverted","boolean",52,1,1,0,null,null,null],
    ["Primary Heartbeat Lock","boolean",53,1,1,0,null,null,"Indicates that the SPARK is in competition mode and will ignore the Secondary Heartbeat until it is power cycled"],
    ["Spark Model","uint",54,4,1,0,null,null,null],
    ["Reserved","uint",58,6,1,0,null,null,null]
  ] },
  { apiClass: 46, apiIndex: 1, lengthBytes: 8, signals: [
    ["Other Fault","boolean",0,1,1,0,null,null,null],
    ["Motor Type Fault","boolean",1,1,1,0,null,null,null],
    ["Sensor Fault","boolean",2,1,1,0,null,null,null],
    ["CAN Fault","boolean",3,1,1,0,null,null,null],
    ["Temperature Fault","boolean",4,1,1,0,null,null,null],
    ["DRV Fault","boolean",5,1,1,0,null,null,null],
    ["ESC EEPROM Fault","boolean",6,1,1,0,null,null,null],
    ["Firmware Fault","boolean",7,1,1,0,null,null,null],
    ["Reserved Actives","uint",8,8,1,0,null,null,"Reserved space for future active (non-sticky) faults and warnings"],
    ["Brownout Warning","boolean",16,1,1,0,null,null,null],
    ["Overcurrent Warning","boolean",17,1,1,0,null,null,null],
    ["ESC EEPROM Warning","boolean",18,1,1,0,null,null,null],
    ["Ext EEPROM Warning","boolean",19,1,1,0,null,null,null],
    ["Sensor Warning","boolean",20,1,1,0,null,null,null],
    ["Stall Warning","boolean",21,1,1,0,null,null,null],
    ["Has Reset Warning","boolean",22,1,1,0,null,null,null],
    ["Other Warning","boolean",23,1,1,0,null,null,null],
    ["Other Sticky Fault","boolean",24,1,1,0,null,null,null],
    ["Motor Type Sticky Fault","boolean",25,1,1,0,null,null,null],
    ["Sensor Sticky Fault","boolean",26,1,1,0,null,null,null],
    ["CAN Sticky Fault","boolean",27,1,1,0,null,null,null],
    ["Temperature Sticky Fault","boolean",28,1,1,0,null,null,null],
    ["DRV Sticky Fault","boolean",29,1,1,0,null,null,null],
    ["ESC EEPROM Sticky Fault","boolean",30,1,1,0,null,null,null],
    ["Firmware Sticky Fault","boolean",31,1,1,0,null,null,null],
    ["Reserved Stickies","uint",32,8,1,0,null,null,"Reserved space for future sticky faults and warnings"],
    ["Brownout Sticky Warning","boolean",40,1,1,0,null,null,null],
    ["Overcurrent Sticky Warning","boolean",41,1,1,0,null,null,null],
    ["ESC EEPROM Sticky Warning","boolean",42,1,1,0,null,null,null],
    ["Ext EEPROM Sticky Warning","boolean",43,1,1,0,null,null,null],
    ["Sensor Sticky Warning","boolean",44,1,1,0,null,null,null],
    ["Stall Sticky Warning","boolean",45,1,1,0,null,null,null],
    ["Has Reset Sticky Warning","boolean",46,1,1,0,null,null,null],
    ["Other Sticky Warning","boolean",47,1,1,0,null,null,null],
    ["Is Follower","boolean",48,1,1,0,null,null,null],
    ["Reserved","uint",49,15,1,0,null,null,null]
  ] },
  { apiClass: 46, apiIndex: 2, lengthBytes: 8, signals: [
    ["Primary Encoder Velocity","float",0,32,1,0,null,null,"By default, the unit is RPM, but it can be changed implicitly using the Velocity Conversion Factor parameter"],
    ["Primary Encoder Position","float",32,32,1,0,null,null,"By default, the unit is rotations, but it can be changed implicitly using the Position Conversion Factor parameter"]
  ] },
  { apiClass: 46, apiIndex: 3, lengthBytes: 8, signals: [
    ["Analog Voltage","uint",0,10,0.0048973607038123,0,0,5,null],
    ["Analog Velocity","int",10,22,0.007812026887906498,0,null,null,"By default, the unit is RPM, but it can be changed implicitly using the Analog Velocity Conversion Factor parameter"],
    ["Analog Position","float",32,32,1,0,null,null,"By default, the unit is rotations, but it can be changed implicitly using the Analog Position Conversion Factor parameter"]
  ] },
  { apiClass: 46, apiIndex: 4, lengthBytes: 8, signals: [
    ["External or Alt Encoder Velocity","float",0,32,1,0,null,null,"By default, the unit is RPM, but it can be changed implicitly using the External/Alternate Encoder Velocity Conversion Factor parameter"],
    ["External or Alt Encoder Position","float",32,32,1,0,null,null,"By default, the unit is rotations, but it can be changed implicitly using the External/Alternate Encoder Position Conversion Factor parameter"]
  ] },
  { apiClass: 46, apiIndex: 5, lengthBytes: 8, signals: [
    ["Duty Cycle Encoder Velocity","float",0,32,1,0,null,null,"By default, the unit is RPM, but it can be changed implicitly using the Duty Cycle Velocity Conversion Factor parameter"],
    ["Duty Cycle Encoder Position","float",32,32,1,0,null,null,"By default, the unit is rotations, but it can be changed implicitly using the Duty Cycle Position Conversion Factor parameter"]
  ] },
  { apiClass: 46, apiIndex: 6, lengthBytes: 8, signals: [
    ["Unadjusted Duty Cycle","uint",0,16,0.00001541161211566339,0,0,1,"The duty cycle from 0 to 1, with no inversion or conversion factor applied"],
    ["Duty Cycle Period","uint",16,16,1,0,null,null,null],
    ["Duty Cycle No Signal","boolean",32,1,1,0,null,null,null],
    ["Duty Cycle Reserved","int",33,31,1,0,null,null,null]
  ] },
  { apiClass: 46, apiIndex: 7, lengthBytes: 8, signals: [
    ["I Accumulation","float",0,32,1,0,null,null,null],
    ["Reserved","int",32,32,1,0,null,null,null]
  ] }
];
